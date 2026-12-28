#!/usr/bin/env node
// The figures of the reports (web/report-figures.js; addFigure() and
// withFigures() of web/reports.js):
//
//   node tools/check_report_figures.mjs
//
// - Which figures the reports of a calibration and of a classification have, in
//   which order, with which captions and widths: those of PATworks'
//   calibration.m and classification.m, written out here from these files.
// - What a figure shows are the numbers of the report beside it: its data are
//   compared with the tables of the same page, and these with NumPy in check_reports.mjs.
// - While the results of the test set are held back no figure has one: twins
//   that differ in nothing else give the same figures, and deliberate faults are found.
// - Those of the writers of a result: which PATworks puts in, where, and that
//   their numbers are those of the result.
// - A builder keeps a copy of a figure, its CSV files are what is linked in the
//   page, and withFigures() leaves every other line of a report as it is.
// - Here, where no page is, a report says of each picture that it is missing.
//   Whether the page puts them in is in tools/check_reports_page.mjs.

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { familyChecks, loadEngine } from "./family_checks.mjs";
import { opened, without } from "./later_parts.mjs";
import { faultOf } from "../web/figure.js";

const { check, refusal, finish } = familyChecks(await loadEngine());
// (A copy of web/ whose files can be given faults.)
const { pw, folder, handed } = await opened("modelReportPart");
const { Dataset, pipeline, pls, snv } = pw;
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(new URL("../web/data/beer.json", import.meta.url), "utf8")));
const [cal, test] = ["calibration", "test"].map((role) => beer.role(role));
const template = pipeline(snv(), pls({ components: 4 }));
const fitted = await template.fit(cal);
const folds = { method: "venetian", folds: 5, blockSize: 1 };
const crossValidation = await pw.crossValidate(template, cal, folds);
const search = await pw.plsPathSearch([[], [snv()]], [1, 2, 3, 4], cal, folds);
const bootstrap = await pw.bootstrapPLS(template, cal, { numBootstraps: 50 });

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

console.log("\nThe report of a calibration\n");
const whole = await pw.report.calibration(fitted, cal, test, { crossValidation, search, bootstrap });
same("beer, with everything: PATworks' figures in its order, with its captions and widths", told(whole), [
  "Spectra coloured by Original extract (% Plato) | 100", "How the model was built | 100", "Spectra by preprocessing stage | 100",
  "Cross-validated error against the number of components | 80", "Cross-validation curve of every candidate | 80",
  "Predicted against reference: calibration and test | 60", "Predicted against reference: calibration and cross-validation | 60", "Residuals of the test set (limits: bias ± 2 SD) | 80", "Agreement with the reference method (test set; bias ± 1.96 SD) | 60",
  "Outlier map: Hotelling T² against Q | 60", "Cook's distance of the calibration samples | 80",
  "Regression vector | 100", "Variable importance (VIP) | 100", "Loadings of the first components | 100", "Scores of calibration and test samples | 60", "Bootstrap confidence bands | 100",
]);
same("... each in its section", placesOf(whole), ["Data", "Pipeline", "Preprocessing", "Model selection", "Model selection", ...Array(4).fill("Performance"), "Diagnostics", "Diagnostics", ...Array(4).fill("Interpretation"), "Uncertainty"]);
check("... nothing is missing, and the page can draw every one", !whole.notShown.length && !whole.warnings.length && whole.figures.every(({ figure }) => faultOf(figure) === null), whole.figures.map(({ figure }) => faultOf(figure)).filter(Boolean).join("; "));

/** What the figures of beer show that is not what the tables of the report have. */
function faultsIn(report) {
  const faults = [];
  const is = (what, ok) => ok || faults.push(what);
  const samples = tableOf(report, "SampleID,Set,Reference");
  const column = (name, set = null) => samples.filter((row) => set === null || row.Set === set).map((row) => row[name]);
  const spectra = figureOf(report, "Spectra coloured").figure;
  is("the spectra", spectra.tables[0].matrix.values.length === 60 * 926 && spectra.tables[0].matrix.values.every((v, k) => v === (k < cal.X.length ? cal.X[k] : test.X[k - cal.X.length])) && near(values(spectra, "Original extract (% Plato)"), column("Reference")));
  const predicted = figureOf(report, "Predicted against reference: calibration and test").figure;
  is("predicted against reference", near(values(predicted, "Predicted"), column("Predicted")) && near(values(predicted, "Reference"), column("Reference")) && values(predicted, "Set").join() === column("Set").join());
  const validated = figureOf(report, "Predicted against reference: calibration and cross-validation").figure;
  is("the cross-validated predictions", near(values(validated, "Predicted").slice(40), column("CrossValidated", "calibration")));
  is("the residuals", near(values(figureOf(report, "Residuals of the test set").figure, "Residual"), column("Error", "test")));
  const metrics = tableOf(report, "Set,Metric");
  is("the errors on the card", near(values(predicted, "RMSE", 1), [metrics[0].RMSE, metrics[2].RMSE]) && near(values(predicted, "Slope", 1), [metrics[0].Slope, metrics[2].Slope]));
  const map = figureOf(report, "Outlier map").figure;
  is("T² and Q", near(values(map, "T2"), column("T2")) && near(values(map, "Q"), column("Q")));
  is("the samples outside", values(map, "Quadrant").filter((one) => one !== "regular").join() === tableOf(report, "SampleID,Set,T2,Q,Quadrant").map((row) => row.Quadrant).join());
  const variables = tableOf(report, "Variable,Axis,Coefficient");
  is("the regression vector", near(values(figureOf(report, "Regression vector").figure, "Coefficient"), variables.map((row) => row.Coefficient)));
  is("VIP", near(values(figureOf(report, "Variable importance").figure, "VIP"), variables.map((row) => row.VIP)));
  is("the scores", near(values(figureOf(report, "Scores").figure, "LV2"), tableOf(report, "SampleID,Set,LV1").map((row) => row.LV2)));
  const cooks = new Map(tableOf(report, "SampleID,CooksDistance").map((row) => [row.SampleID, row.CooksDistance]));
  is("Cook's distance", near(values(figureOf(report, "Cook's distance").figure, "Cook's distance"), cal.ids.map((id) => cooks.get(id))));
  const path = tableOf(report, "Candidate,NumComponents").filter((row) => row.Candidate === "2");
  is("the error of every number of components", near(values(figureOf(report, "Cross-validated error").figure, "RMSECV"), path.map((row) => row.Score)));
  return faults;
}
check("the numbers of the figures are those of the tables beside them", !faultsIn(whole).length, faultsIn(whole).join("; "));

{
  const { html, files, figures } = whole;
  const page = html.split("</head>")[1];
  check("each stands in the page with its caption, its width, and a sentence that the picture is missing and where its numbers are", figures.every(({ id, caption, width, dataFiles }) => {
    const [, own] = page.split(`<figure id="${id}" style="max-width:${width}%">\n`);
    return own?.startsWith(`<!--${id}--><p class="pw-note">The picture is not in this copy of the report`) && own.split(`<!--/${id}-->`)[0].includes(` Its numbers are in ${dataFiles.join(", ")}.`) && seen(own.split("</figure>")[0]).includes(caption);
  }) && times(page, "<figure ") === 16 && !/<img/.test(page));
  const links = figures.flatMap(({ dataFiles }) => dataFiles).map((name) => [name, new RegExp(`download="${name}" href="data:text/csv;charset=utf-8,([^"]*)"`).exec(html)?.[1]]);
  const inside = links.filter(([, data]) => data !== undefined);
  check("their data are files of the report, and in the page unless they are long, which it says", inside.length > 15 && inside.every(([name, data]) => decodeURIComponent(data) === files[name]) && links.filter(([, data]) => data === undefined).every(([name]) => encodeURIComponent(files[name]).length > 2e5) && figures.every(({ id, dataFiles }) => {
    // (Once under a figure, for a reader who has not the script.)
    const [own] = html.split(`<figure id="${id}"`)[1].split("</figure>");
    const apart = dataFiles.filter((name) => !own.includes(`download="${name}"`)).length;
    return times(own, "too many for this page.") === Math.min(1, apart) && !/files of the report/.test(own);
  }), links.filter(([, data]) => data === undefined).map(([name]) => name).join());
  check("the page without its pictures is shorter than 1 MB", html.length < 1e6, String(html.length));
  const json = JSON.parse(files["report.json"]);
  check("report.json names them by section, with their data (summaryStruct of Report.m)", json.Sections.find(({ Title }) => Title === "Performance").Figures.map(({ Caption, DataFile }) => `${Caption} ${DataFile}`).join() === figures.slice(5, 9).map(({ caption, dataFiles }) => `${caption} ${dataFiles[0]}`).join());
  check("the CSV files of the tables are still told apart from those of the figures", whole.tables.every((name) => /^table-\d+\.csv$/.test(name)));
}

const part = async (options, data = test) => told(await pw.report.calibration(fitted, cal, data, options)).map((one) => one.replace(/ \| \d+$/, ""));
same("without a test set and a cross-validation: the calibration set alone, and its residuals", await part({ sections: ["performance", "interpretation"] }, null), ["Predicted against reference: calibration", "Residuals of the calibration set (limits: bias ± 2 SD)", "Regression vector", "Variable importance (VIP)", "Loadings of the first components", "Scores of the calibration samples"]);
same("with a cross-validation: the residuals of its predictions", await part({ sections: ["performance"], crossValidation }, null), ["Predicted against reference: calibration", "Predicted against reference: calibration and cross-validation", "Residuals of the cross-validated predictions (limits: bias ± 2 SD)"]);
same("only the sections that are asked for have theirs", await part({ sections: ["summary", "pipeline", "provenance"] }), ["How the model was built"]);
{
  const steps = [snv(), pw.savgol({ window: 7 }), pw.savgol({ window: 9, derivative: 1 }), pw.meanCenter()];
  const { figures } = await pw.report.calibration(await pipeline(...steps, pls({ components: 2 })).fit(cal), cal, null, { sections: ["preprocessing"] });
  same("four steps: at most three stages, the raw spectra, those in the middle and those at the end", figures[0].figure.info.stages.map(({ stage }) => stage), [0, 2, 4]);
  const bare = await pw.report.calibration(await pipeline(pls({ components: 2 })).fit(cal), cal, null, { sections: ["preprocessing"] });
  check("no steps: said, and no figure", !bare.figures.length && seen(bare.html).includes("The model has no preprocessing steps.") && !bare.notShown.length);
}
{
  const at = (d) => d.withSamples([{ name: "Time", values: d.ids.map((_, i) => `2026-03-${String(1 + (i % 28)).padStart(2, "0")} 10:00`), type: "time" }]);
  const [timed, timedTest] = [at(cal), at(test)];
  const captions = async (data, options = {}) => told(await pw.report.calibration(fitted, timed, data, { sections: ["performance"], ...options })).filter((one) => /against time/.test(one)).join();
  same("a column Time: the residuals against it, of the test set, the cross-validation or the calibration", [await captions(timedTest), await captions(null, { crossValidation }), await captions(null), await captions(test)], ["the test set", "the cross-validated predictions", "the calibration set", "the calibration set"].map((what) => `Residuals of ${what} against time | 80`));
  const { checks } = await pw.report.calibration(fitted, timed, null, {});
  const inWords = await pw.report.calibration(fitted, cal.withSamples([{ name: "time", values: cal.ids.map((_, i) => `day ${i}`) }]), null, {});
  check("a column of that name that holds words: why not, as expected", inWords.notShown.length === 1 && inWords.notShown[0].expected && /holds text/.test(inWords.notShown[0].reason) && !inWords.checks.some(({ rule }) => rule === "time"), JSON.stringify(inWords.notShown));
  check("... and a sentence among the checks (groupSummary.m)", checks.some(({ rule, sentence }) => rule === "time" && /column Time: residuals are also shown against time under Performance/.test(sentence)));
}
{
  const screen = await pw.screenPLS({ prep: [null, snv()] }, [1, 2], cal, folds);
  const grid = await pw.gridSearch(({ window }) => pipeline(pw.savgol({ window }), pls({ components: 2 })), { window: [7, 11] }, cal, folds);
  const of = async (one) => pw.report.calibration(fitted, cal, null, { search: one, sections: ["selection"] });
  const [first, second] = [await of(screen), await of(grid)];
  same("a screen has one figure of its own", told(first), ["Screened pipelines: RMSECV against RMSECV/RMSEC | 70"]);
  check("a search over something else than components: why there is no curve, as expected", !second.figures.length && second.notShown.length === 1 && second.notShown[0].expected && /number of components/.test(second.notShown[0].reason) && !second.warnings.length, JSON.stringify(second.notShown));
  // What the reason advises can be done.
  const [called, renamed] = await Promise.all([pw.gridSearch(({ k }) => pipeline(snv(), pls({ components: k })), { k: [1, 2, 3] }, cal, folds), pw.gridSearch(({ components }) => pipeline(snv(), pls({ components })), { components: [1, 2, 3] }, cal, folds)]);
  const [third, fourth] = [await of(called), await of(renamed)];
  const [{ reason }] = third.notShown;
  check("... of components under another name: what to do is no option that the report refuses", /\(k\)\. If one of them is that number, call it components in the search, or draw pw\.plots\.candidates\(search, cal, \{ componentParameter: /.test(reason) && reason.includes("withFigures()") && !/say which/.test(reason), reason);
  const added = await pw.report.withFigures(third, [{ figure: await pw.plots.candidates(called, cal, { componentParameter: "k" }) }]);
  same("... and both ways give the figure", [added.figures.length, told(fourth)], [1, ["Cross-validation curve of every candidate | 80"]]);
  const forest = await pipeline(pw.knnRegression({ neighbors: 3 })).fit(cal);
  same("a model without a regression vector: its permutation importance", told(await pw.report.calibration(forest, cal, test, { sections: ["interpretation"] })), ["Permutation importance on the test set: increase of RMSE (% Plato) when a region is shuffled between samples | 100"]);
}
{
  // Two sets numbered alike; a test set with several responses; a model of several.
  const numbered = (d) => new Dataset({ ...d, ids: d.ids.map((_, i) => String(i + 1)) });
  const [a, b] = [numbered(cal), numbered(test)];
  const alike = await pw.report.calibration(await template.fit(a), a, b, {});
  const ids = values(figureOf(alike, "Outlier map").figure, "Sample");
  check("two sets that are both numbered from 1: the test samples say so in a figure of both", !alike.notShown.length && new Set(ids).size === 60 && ids[40] === "1 (test)" && ids[0] === "1", JSON.stringify(alike.notShown));
  const both = (d) => { const { y, responseName, responseUnit, ...rest } = d; return new Dataset({ ...rest, Y: Float64Array.from({ length: 2 * d.rows }, (_, k) => (k % 2 ? 60 - 2 * y[k >> 1] : y[k >> 1])), responseNames: ["Extract", "Water"], responseUnits: ["% Plato", "%"] }); };
  const model = await template.fit(both(cal));
  const water = await pw.report.calibration(model, both(cal), both(test), { response: "Water" });
  const reference = values(figureOf(water, "Predicted against reference").figure, "Reference");
  check("one of two responses: the figures are of that one", !water.warnings.length && near(reference, [...cal.y, ...test.y].map((v) => 60 - 2 * v)) && figureOf(water, "Regression vector").figure.info.response === "Water" && figureOf(water, "Spectra coloured by Water (%)"), JSON.stringify(water.notShown));
  // What the figures work out again they do with both responses: a step that learned from both, a search and a cross-validation of both.
  const learning = pipeline(pw.osc({ numComponents: 1 }), snv(), pls({ components: 3 }));
  const uneven = (d, names = ["Extract", "Water"]) => { const two = both(d); return new Dataset({ ...two, Y: two.Y.map((v, k) => (k % 2 ? v + (k % 7) / 5 : v)), responseNames: names }); };
  const joint = await learning.fit(uneven(cal));
  const [runs, grid, boot] = [await pw.crossValidate(learning, uneven(cal), folds), await pw.plsPathSearch([[], [snv()]], [1, 2, 3], uneven(cal), folds), await pw.bootstrapPLS(3, uneven(cal), { numBootstraps: 50 })];
  const all = { response: "water", crossValidation: runs, search: grid, bootstrap: boot };
  const whole = await pw.report.calibration(joint, uneven(cal), uneven(test), all);
  const about = (report) => report.figures.map(({ caption, figure }) => [caption, figure.subtitle, figure.card, figure.tables]);
  check("a model of both: no figure is missing, the counts of components and the preprocessing included", !whole.notShown.length && !whole.warnings.length && ["How the model was built", "Spectra by preprocessing", "Cross-validated error against", "Cook's distance", "Bootstrap"].every((name) => figureOf(whole, name)), JSON.stringify([whole.notShown, told(whole)]));
  const { rows: moved } = (await joint.cooksDistance(uneven(cal))).perResponse[1];
  check("... Cook's distance and the bands are those of Water, the RMSEC beside the search the mean of both", near(values(figureOf(whole, "Cook's distance").figure, "Cook's distance"), moved.map((row) => row.cooksDistance)) && /  ·  Water  ·  /.test(figureOf(whole, "Bootstrap").figure.subtitle) && /Mean RMSEC of 2 responses/.test(figureOf(whole, "Cross-validated error").figure.card.join()) && /Water: RMSEC .*RMSECV/.test(figureOf(whole, "How the model").figure.card.join()), JSON.stringify(figureOf(whole, "How the model").figure.card));
  const turned = uneven(cal, ["EXTRACT", " water"]).response([" water", "EXTRACT"]);
  same("... and the same from data with the names in capitals and in another order", about(await pw.report.calibration(joint, turned, uneven(test), { ...all, sections: ["pipeline", "preprocessing", "selection", "diagnostics"] })), about(await pw.report.calibration(joint, uneven(cal), uneven(test), { ...all, sections: ["pipeline", "preprocessing", "selection", "diagnostics"] })));
  const lacking = (await pw.report.calibration(joint, uneven(cal).response("Water"), null, { sections: ["preprocessing"] })).notShown;
  check("... with one of the two it says why a step that learned from both is not drawn", lacking.length === 1 && lacking[0].expected && /learned from 2 responses/.test(lacking[0].reason), JSON.stringify(lacking));
}

{
  // One test sample: a residual has no SD, as SEP and the limits of agreement have none.
  const few = cal.take([0, 1, 2, 3, 4, 5]);
  const one = await pw.report.calibration(await pipeline(pls({ components: 1 })).fit(few), few, test.take([0]), { sections: ["performance"] });
  const residuals = figureOf(one, "Residuals of the test set");
  check("one test sample: its residual without limits, which the caption does not name either", residuals.caption === "Residuals of the test set" && !residuals.figure.info.limits.length && !residuals.figure.legend.some(({ label }) => /SD/.test(label)), residuals.caption);
}
{
  // The numbers of large figures: written when they are read, and not before.
  const [rows, cols] = [90, 1000];
  const large = new Dataset({ name: "large", ids: Array.from({ length: rows }, (_, i) => `s${i}`), axis: Array.from({ length: cols }, (_, j) => j + 1), X: Float64Array.from({ length: rows * cols }, (_, k) => Math.sin(k) + (k % cols) / 100), y: Float64Array.from({ length: rows }, (_, i) => i + Math.sin(i)), roles: Array(rows).fill("calibration") });
  const report = await pw.report.calibration(await template.fit(large), large, null, { sections: ["data", "preprocessing"] });
  const later = (files) => Object.keys(files).filter((name) => Object.getOwnPropertyDescriptor(files, name).get);
  const names = ["figure-01-data.csv", "figure-02-data.csv", "figure-02-data-after-step-1.csv"];
  const more = await pw.report.withFigures(report, [{ figure: await pw.plots.spectra(large) }]);
  same("the numbers of a large figure are not written before they are read, by no function that passes the report on", [later(report.files), later(more.files)], [names, [...names, "figure-03-data.csv"]]);
  const read = rowsOf(more.files[names[0]]);
  check("... then they are all there, the same each time, and a script can put its own in their place", read.length === rows && near([read[7]["12"]], [large.X[7 * cols + 11]]) && more.files[names[0]] === report.files[names[0]] && { ...report }.files[names[1]].length > 1e6 && ((more.files[names[0]] = "own"), more.files[names[0]] === "own" && report.files[names[0]] !== "own"));
  check("... and the page is told once below each figure", times(report.html, "The plotted numbers are too many for this page.") === 2);
}

{
  // A pipeline whose components were turned: what does not rest on the error of a number, or on the order of the components, is there.
  const [of, turned] = await Promise.all([pw.pipeline(snv(), pls({ components: 3 })), pw.pipeline(snv(), pw.pcr({ components: 3 }))].map(async (one) => {
    const model = await one.fit(cal);
    const { rotated } = await pw.orthomax(model);
    return { rotated, before: await pw.report.calibration(model, cal, test), after: await pw.report.calibration(rotated, cal, test) };
  }));
  const without = ["Cook's distance of the calibration samples", "Variable importance (VIP)"];
  same("a rotated pls(): the figures of the model before, but for Cook's distance and VIP, whose reasons are listed", [of.after.figures.map(({ caption }) => caption), of.after.notShown.map(({ item }) => item)], [of.before.figures.map(({ caption }) => caption).filter((caption) => !without.some((one) => caption.startsWith(one))), without]);
  same("... the errors are the same", of.after.metrics, of.before.metrics);
  check("... the loadings in the table are the turned ones", near(rowsOf(Object.values(of.after.files).find((text) => /^[^\n]*,LoadingLV2/.test(text)) ?? "").map((row) => Number(row.LoadingLV2)), Array.from({ length: cal.cols }, (_, j) => of.rotated.loadings[3 * j + 1])), JSON.stringify(of.after.tables));
  check("the components of a rotated pcr() are PC", /Loadings of the first components|LoadingPC1/.test(JSON.stringify(turned.after.files)) && !/LoadingLV1/.test(JSON.stringify(turned.after.files)));
  // It says that it is rotated, in words and with what makes the same model again.
  const text = "SNV + PLS (3 components, rotated)";
  same("the report of a rotated pls() says so: on its page, in report.json and beneath its figures", [seen(of.after.html).includes(text), JSON.parse(of.after.files["report.json"]).Provenance.Model, figureOf(of.after, "Predicted against reference").figure.subtitle.startsWith(text), /otated/.test(seen(of.before.html))], [true, text, true, false]);
  const settings = tableOf(of.after, "Step,Name,Setting,Value").filter(({ Name }) => Name === "Rotation of the components");
  const matrix = settings.filter(({ Setting }) => Setting.startsWith("row ")).flatMap(({ Value }) => Value.slice(1, -1).split(" "));
  check("... the settings name the method and hold the rotation", settings.some(({ Setting, Value }) => Setting === "method" && Value === "varimax") && near(Array.from(of.rotated.rotation), matrix), JSON.stringify(settings));
  const model = await pipeline(pls({ components: 2 })).fit(cal);
  const plain = await pw.report.calibration((await pw.orthomax(model)).rotated, cal, null, { sections: ["preprocessing"] });
  check("... a rotation is no preprocessing", seen(plain.html).includes("The model has no preprocessing steps."));
  // The error of a cross-validation of another number of components is not that of a rotated model either.
  const [other, equal] = await Promise.all([1, 2].map((components) => pw.crossValidate(pipeline(pls({ components })), cal, { folds: 5 })));
  const flagged = async (crossValidation) => JSON.parse((await pw.report.calibration((await pw.orthomax(model)).rotated, cal, null, { crossValidation, sections: ["summary"] })).files["report.json"]);
  const [wrong, right] = [await flagged(other), await flagged(equal)].map((data) => JSON.stringify(data).includes("The cross-validation is of 1 component, the model has 2: RMSECV is not that of this model."));
  same("... a cross-validation of another number of components is flagged, one of the same is not", [wrong, right], [true, false]);
  // Spectra with gaps, which the model fills: what the report has of the model before, it has of the rotated one.
  const holed = (d, at) => new Dataset({ ...d, X: d.X.map((v, k) => (k === at ? NaN : v)) });
  const [torn, tornTest] = [holed(cal, 7), holed(test, 3 * test.cols + 7)];
  const filling = await pipeline(pls({ components: 2, missingX: "em" })).fit(torn);
  const [first, second] = [await pw.report.calibration(filling, torn, tornTest), await pw.report.calibration((await pw.orthomax(filling)).rotated, torn, tornTest)];
  const outside = ({ html }) => seen(html).match(/\d+ of \d+ (calibration|test) samples? (is|are) outside the [^;]*;/g)?.length ?? 0;
  const lacking = ["Cook's distance", "Variable importance"];
  const left = (items) => items.filter((text) => !lacking.some((one) => text.startsWith(one)));
  check("... (the model before has them)", outside(first) === 2 && first.figures.some(({ caption }) => caption.startsWith("Scores of calibration")), String(outside(first)));
  same("... with gaps that the model fills: T², Q and the scores as of the model before", [left(second.figures.map(({ caption }) => caption)), left(second.notShown.map(({ item }) => item)), outside(second)], [left(first.figures.map(({ caption }) => caption)), left(first.notShown.map(({ item }) => item)), outside(first)]);
  check("... and the outlier map that is not there is laid to the gaps, not to a step", [first, second].every(({ notShown }) => notShown.some(({ item, reason }) => item.startsWith("Figure: Outlier map") && /^the model filled gaps in the calibration spectra/.test(reason))), JSON.stringify(first.notShown));
  check("what a rotated model lacks is found in the model before it", lacking.every((what) => second.notShown.some(({ item, reason }) => item.startsWith(what) && reason.endsWith("give model.base"))), JSON.stringify(second.notShown));
  // Behind an imputer and SNV the gaps are filled there, and the steps are applied to every row.
  const behind = await pipeline(pw.pcaImputerStep({ numComponents: 3 }), snv(), pls({ components: 2, missingX: "em" })).fit(torn);
  const beyond = async (fitted) => seen((await pw.report.calibration(fitted, torn, tornTest)).html).match(/\d+ of \d+ (calibration|test) samples? (is|are) outside/g);
  const [counts, countsTurned] = [await beyond(behind), await beyond((await pw.orthomax(behind)).rotated)];
  same("... with an imputer and SNV before it: as many samples outside the limits as of the model before", [countsTurned, counts.length], [counts, 2]);
}

console.log("\nThe report of a classification\n");
const twoClasses = (d) => pw.datasets.withClasses(d, (row) => (row.reference < 11 ? "low" : "high"));
const [classCal, classTest] = [twoClasses(cal), twoClasses(test)];
const plsda = await pipeline(snv(), pw.plsda({ components: 2 })).fit(classCal);
{
  const report = await pw.report.classification(plsda, classCal, classTest);
  same("PLS-DA: PATworks' figures in its order, with its captions and widths", told(report), ["Spectra coloured by class | 100", "Confusion matrix: calibration | 60", "Confusion matrix: test | 60", "Class distances (Coomans plot) | 60", "Scores coloured by class | 60"]);
  same("... each in its section", placesOf(report), ["Data", "Performance", "Performance", "Class distances", "Scores"]);
  check("... nothing is missing, and the page can draw every one", !report.notShown.length && !report.warnings.length && report.figures.every(({ figure }) => faultOf(figure) === null));
  const [counts] = report.confusion.filter(({ set }) => set === "test");
  const matrix = figureOf(report, "Confusion matrix: test").figure;
  same("the counts of the test set are those of the table", values(matrix, "Count"), counts.counts.flat());
  const distances = tableOf(report, "SampleID,Set,TrueClass,PredictedClass,To ");
  const drawn = figureOf(report, "Class distances").figure.tables[0].columns.slice(-2).map((column) => Array.from(column.values));
  check("the distances too", near(drawn[0], distances.map((row) => row[`To ${plsda.classes[0]}`])) && near(drawn[1], distances.map((row) => row[`To ${plsda.classes[1]}`])));
  const simca = await pw.report.classification(await pipeline(snv(), pw.simca({ components: 2 })).fit(classCal), classCal, classTest);
  same("SIMCA: distances, and why there are no scores", [told(simca).slice(3), simca.notShown.map(({ section, expected }) => [section, expected])], [["Class distances (Coomans plot) | 60"], [["Scores", true]]]);
  const { figures, notShown } = await pw.report.classification(plsda, classCal, test);
  check("a test set without classes: in the figures as such, and no matrix", !figures.some(({ caption }) => caption === "Confusion matrix: test") && values(figures.find(({ caption }) => /^Scores/.test(caption)).figure, "Colour").slice(40).every((one) => one === "No true class") && notShown.length === 1);

  // Of a rotated plsda() the scores are its own, in the table and in the figure, with and without a step before it.
  for (const steps of [[], [snv()]]) {
    const { rotated } = await pw.orthomax(await pipeline(...steps, pw.plsda({ components: 3 })).fit(classCal));
    const said = await pw.report.classification(rotated, classCal, classTest);
    const own = [...(await rotated.transform(classCal)).scores, ...(await rotated.transform(classTest)).scores];
    const table = tableOf(said, "SampleID,Set,TrueClass,PredictedClass,LV1").flatMap((row) => [row.LV1, row.LV2, row.LV3]);
    const drawn = figureOf(said, "Scores coloured by class")?.figure.tables[0].columns ?? [];
    const what = `a rotated plsda() ${steps.length ? "behind snv()" : "alone"}`;
    check(`${what}: its report has its own scores, as a table and as a figure`, near(own, table) && [0, 1].every((c) => near(drawn.find(({ name }) => name === `LV${c + 1}`)?.values ?? [], own.filter((_, i) => i % 3 === c))), JSON.stringify(said.notShown));
    check("... the distances to the classes are laid to the rotation", said.notShown.some(({ item, reason }) => item === "Distances to the classes" && reason.endsWith("give model.base")), JSON.stringify(said.notShown));
    check("... no sentence blames a step, and its matrices say what it is", !/looks at all samples/.test(seen(said.html)) && figureOf(said, "Confusion matrix: test").figure.subtitle.startsWith(`${steps.length ? "SNV + " : ""}PLSDA (3 components, rotated)`), figureOf(said, "Confusion matrix: test").figure.subtitle);
    const blind = await pw.report.classification(rotated, classCal, classTest, hidden);
    same("... held back: the same scores", tableOf(blind, "SampleID,Set,").length ? figureOf(blind, "Scores coloured by class").figure.tables[0].columns.find(({ name }) => name === "LV1").values.length : 0, 60);
    const counted = await pw.crossValidate(pipeline(...steps, pw.plsda({ components: 2 })), classCal, { folds: 5 });
    const flag = seen((await pw.report.classification(rotated, classCal, classTest, { crossValidation: counted })).html);
    check("... a cross-validation of another number of components is flagged", flag.includes("The cross-validation is of 2 components, the model has 3: its accuracy is not that of this model."));
  }
  {
    // Rows with gaps that the model fills have scores in its report, turned or not.
    const holed = (d, at) => new Dataset({ ...d, X: d.X.map((v, k) => (k === at ? NaN : v)) });
    const [torn, tornTest] = [holed(classCal, 7), holed(classTest, 5)];
    const { rotated } = await pw.orthomax(await pipeline(pw.plsda({ components: 2, missingX: "em" })).fit(torn));
    const said = await pw.report.classification(rotated, torn, tornTest);
    const own = [...(await rotated.transform(torn)).scores, ...(await rotated.transform(tornTest)).scores];
    check("a rotated plsda() that fills gaps: the scores of all samples, as a table and as a figure", near(own, tableOf(said, "SampleID,Set,TrueClass,PredictedClass,LV1").flatMap((row) => [row.LV1, row.LV2])) && figureOf(said, "Scores coloured by class")?.figure.tables[0].columns[0].values.length === 60, JSON.stringify(said.notShown));
  }
}

console.log("\nWhile the results are held back\n");
const twins = [0, 1].map((k) => new Dataset({ ...test, name: k ? "mean 7654.321" : "Lot", y: test.y.map((v, i) => (k ? 7654.321 + i : v)), classes: test.ids.map((_, i) => (k ? `fails ${i % 3}` : ["low", "high"][i % 2])), className: "Quality", groups: test.ids.map((_, i) => (k ? `7654.321 ${i % 4}` : `new ${i % 4}`)), groupName: "Batch" }).withSamples([{ name: "Remark", values: test.ids.map((_, i) => `${k} ${i}`) }]));
const { calibration, classification } = pw.report;
/** What the figures of two reports, made by `run` of the twins, tell of their results. */
async function leaksOf(run) {
  const texts = [];
  for (const twin of twins) texts.push(JSON.stringify((await run(twin)).figures, (_, v) => (ArrayBuffer.isView(v) ? Array.from(v, String) : typeof v === "number" ? String(v) : v)));
  return [...(texts[0] === texts[1] ? [] : ["they differ"]), ...(/(?<!\d|\d\.)7654|fails|new \d|Remark|Quality/.test(texts[1]) ? ["a result is in one"] : [])];
}
{
  const blind = await calibration(fitted, cal, twins[1], { crossValidation, ...hidden });
  same("held back: the figures that need no result of the test set", told(blind).map((one) => one.replace(/ \| \d+$/, "")), ["Spectra coloured by Original extract (% Plato)", "How the model was built", "Spectra by preprocessing stage", "Predicted against reference: calibration", "Predicted against reference: calibration and cross-validation", "Residuals of the cross-validated predictions (limits: bias ± 2 SD)", "Outlier map: Hotelling T² against Q", "Cook's distance of the calibration samples", "Regression vector", "Variable importance (VIP)", "Loadings of the first components", "Scores of calibration and test samples"]);
  const spectra = blind.figures[0].figure;
  check("... in which the test samples are, without a colour", values(spectra, "Original extract (% Plato)").slice(40).every(Number.isNaN) && values(spectra, "Missing").filter(Boolean).length === 20);
  for (const [what, run] of [["a calibration", (twin) => calibration(fitted, cal, twin, { crossValidation, ...hidden })], ["a classification", (twin) => classification(plsda, classCal, twin, hidden)]]) {
    const found = await leaksOf(run);
    check(`the figures of ${what}: two test sets that differ only in their results give the same, to the last digit`, !found.length, found.join("; "));
    check("... and not once they are shown", (await leaksOf((twin) => (what === "a calibration" ? calibration : classification)(what === "a calibration" ? fitted : plsda, what === "a calibration" ? cal : classCal, twin, { confirmation: { testResultsShown: true } }))).length === 2);
  }
  const loud = Object.assign(await template.fit(cal), { transform: async (d) => ({ ...(await fitted.transform(d)), warnings: [`the group ${d.groups?.at(-1)} of ${d.samples?.names} is new`] }) });
  const [quiet, open] = [await calibration(loud, cal, twins[1], { sections: ["interpretation"], ...hidden }), await calibration(loud, cal, twins[1], { sections: ["interpretation"], confirmation: { testResultsShown: true } })];
  check("what a model says of the rows is not in a figure either", figureOf(quiet, "Scores").figure.note === undefined && /is new/.test(figureOf(open, "Scores").figure.note), figureOf(quiet, "Scores").figure.note);
}

console.log("\nDeliberate faults\n");
let copies = 0;
/** The reports with a fault in one of their files. */
async function reportsWith(file, was, is) {
  const text = readFileSync(`${folder}/${file}.js`, "utf8");
  if (text.split(was).length !== 2) throw new Error(`${file}.js has not once: ${was}`);
  const name = `${file}-fault-${++copies}.js`;
  writeFileSync(`${folder}/${name}`, text.replace(was, () => is));
  if (file === "report-models") return (await import(pathToFileURL(`${folder}/${name}`))).functions(handed());
  return reportsWith("report-models", `"./${file}.js"`, `"./${name}"`);
}
{
  const leaking = async (...fault) => {
    const reports = await reportsWith(...fault);
    return [...(await leaksOf((twin) => reports.calibration(fitted, cal, twin, { crossValidation, ...hidden }))), ...(await leaksOf((twin) => reports.classification(plsda, classCal, twin, hidden)))];
  };
  const differs = async (...fault) => faultsIn(await (await reportsWith(...fault)).calibration(fitted, cal, test, { crossValidation, search, bootstrap }));
  for (const [what, list] of Object.entries({
    "the references of a test set that is held back": await leaking("report-models", "reference: reference.y, predicted, testPredicted,", "reference: arguments[3].y, predicted, testPredicted,"),
    "the predictions of the model in place of those of the cross-validation": await differs("report-figures", 'const cv = crossValidated && { ids: cal.ids, values: crossValidated };', "const cv = crossValidated && { ids: cal.ids, values: predicted };"),
    "residuals with their sign turned": await differs("report-figures", "{ ids: test.ids, values: testPredicted }, ofTest]", "{ ids: test.ids, values: testPredicted.map((v, i) => 2 * reference[i] - v) }, ofTest]"),
  })) check(`found: ${what}`, list.length > 0, "not found");
}

console.log("\nThe report of a method's performance\n");
const study = [];
["one", "two"].forEach((Condition, c) => [10, 20, 30].forEach((Reference, l) => ["A", "B"].forEach((Lab, m) => [1, 2].forEach((Day) => [1, 2].forEach((p) => study.push({ Condition, Reference, Result: Reference + 0.3 * m - 0.12 * Day + 0.07 * p * (c + 1) + 0.02 * l, Lab, Day: Lab + Day, Preparation: `${Condition}${Reference}${Lab}${Day}${p}` }))))));
const assessed = await pw.assessMethodPerformance(study, { units: "mg", scope: "intermediate", independentUnit: "Preparation", errorLimit: 0.6, projectedErrorLimit: 0.6, numSimulations: 40 });
/** The heading that stands above each figure on the page. */
const headingsOf = ({ html, figures }) => figures.map(({ id }) => seen([...html.split(`<figure id="${id}"`)[0].matchAll(/<h[1-3]>(.*?)<\/h[1-3]>/g)].at(-1)[1]));
{
  const report = await pw.writeMethodPerformanceReport(assessed);
  same("a figure for each condition, in their order (publish() of writeMethodPerformanceReport.m)", told(report), ["Measurement error and precision: one | 100", "Measurement error and precision: two | 100"]);
  const after = report.html.lastIndexOf('</figure>');
  check("... after the tables, before the files", after > report.html.lastIndexOf("</table>") && after < report.html.indexOf("<h2>Evidence and settings</h2>") && report.html.indexOf("<figure ") > report.html.lastIndexOf("</table>"));
  check("... which the page can draw, and whose numbers are those of the tables", report.figures.every(({ figure }, k) => {
    const own = (list) => list.filter(({ condition }) => condition === ["one", "two"][k]);
    return faultOf(figure) === null && near(values(figure, "Mean error"), own(assessed.levels).map(({ bias }) => bias)) && near(values(figure, "Projected error from"), own(assessed.levels).map(({ projectedLower }) => projectedLower)) && near(values(figure, "SD", 1), own(assessed.precision).map(({ sd }) => sd));
  }));
  check("... and are files of the report, beside PATworks' own tables", report.figures.every(({ dataFiles }) => dataFiles.length === 3 && dataFiles.every((name) => name in report.files)) && report.tables.length === 14 && !report.tables.some((name) => name.startsWith("figure")) && near(values(report.figures[1].figure, "Mean error"), rowsOf(report.files["figure-02-data.csv"]).map((row) => row["Mean error"])), Object.keys(report.files).join());
  const bare = await pw.writeMethodPerformanceReport(assessed, { includePlots: false });
  check("includePlots: false: the same page without them", !bare.figures.length && !/<figure|figure-01/.test(bare.html) && Object.keys(bare.files).length === 16 && bare.html.split("\n").every((line) => report.html.includes(line)));
  const [one] = (await pw.writeMethodPerformanceReport(await pw.assessMethodPerformance(study.filter(({ Condition }) => Condition === "one"), { units: "mg" }))).figures;
  same("one condition is not named", one.caption, "Measurement error and precision");
}

console.log("\nThe reports of a precision study and of a comparison\n");
/** Whether the page has no link that leads out of it, and those of `names` hold these files. */
const holds = ({ html, files }, names) => !/(?:src|href)="(?!data:|#)/.test(html) && names.every((name) => decodeURIComponent(new RegExp(`download="${name}" href="data:text/[a-z]+;charset=utf-8,([^"]*)"`).exec(html)?.[1] ?? "") === files[name]);
/** The standard deviations of a plan, whatever their unit. */
const planOf = (figure) => Array.from(figure.tables[0].columns.find(({ name }) => name.startsWith("SD (")).values);
/** Every line of a report without its links, which are the only ones that its figures change. */
const linesOf = (html) => html.split("\n").filter((line) => !line.startsWith("<li><a "));
{
  const [materials, scans] = [["m", "n"], [1, 2, 3]];
  const plan = ["static", "moving"].flatMap((Condition, c) => materials.flatMap((Material, m) => [1, 2, 3].flatMap((p) => scans.map((s) => ({ Condition, Material, Preparation: `${Condition}${Material}${p}`, X: [0, 1].map((j) => 1 + m + 0.1 * (c + 1) * Math.sin(7 * p + 3 * m + j) + 0.02 * Math.cos(11 * s + 5 * p + j)) })))));
  const input = [{ X: Float64Array.from(plan.flatMap(({ X }) => X)), rows: plan.length, cols: 2 }, Object.fromEntries(["Condition", "Material", "Preparation"].map((key) => [key, plan.map((row) => row[key])]))];
  const precision = await pw.assessSpectralPrecision(...input, { model: [1, 0], numSimulations: 20 });
  const bare = pw.writeSpectralPrecisionReport(precision);
  const report = await pw.writeSpectralPrecisionReport(precision, { includePlots: true });
  same("precision: a figure for each condition (saved.Figures of SpectralPrecisionTest.m)", told(report), ["static", "moving"].map((one) => `Spectral precision by source and scans per result: ${one} | 100`));
  same("... below the recommendation, before the tables", [headingsOf(report), report.html.split("</figure>\n<h2>").at(-1).split("<")[0]], [["Recommendation", "Recommendation"], "Recommendation"]);
  check("... whose numbers are those of the result", report.figures.every(({ figure }, k) => faultOf(figure) === null && JSON.stringify(figure.info).includes(["static", "moving"][k]) && near(planOf(figure), precision.planning.filter(({ condition }) => condition === ["static", "moving"][k]).map(({ sd }) => sd))), JSON.stringify(report.figures[0].figure.tables.map(({ name, columns }) => [name, columns.map((one) => one.name)])));
  check("... without the word to a script that there are other conditions", report.figures.every(({ figure }) => !/name another/.test(figure.note ?? "")) && /name another/.test((await pw.plots.spectralPrecision(precision)).note));
  check("... every other line as it was, and the tables inside the page", linesOf(bare.html).every((line) => report.html.includes(line)) && holds(report, [...bare.tables, "settings.json"]) && report.files["index.html"] === report.html && report.tables.join() === bare.tables.join() && report.name === "spectral-precision.html" && !report.notShown.length && !report.heldBack);
  check("without includePlots, or with false, it is the report of before, at once", !(bare instanceof Promise) && !bare.figures.length && pw.writeSpectralPrecisionReport(precision, { includePlots: false }).html === bare.html && Object.keys(bare).join() === "html,files,tables,figures");
  {
    // Conditions without a common material have no contrast: said, and no empty panel.
    const study = { ...input[1], Material: plan.map(({ Condition, Material }) => (Condition === "moving" ? `other ${Material}` : Material)) };
    const { figures } = await pw.writeSpectralPrecisionReport(await pw.assessSpectralPrecision(input[0], study, { numSimulations: 0 }), { includePlots: true });
    check("... conditions that share no material: no empty panel, and why", report.figures.every(({ figure }) => figure.panels.length === 3 && !/not compared/.test(figure.note ?? "")) && figures.every(({ figure }) => faultOf(figure) === null && figure.panels.length === 2 && figure.tables.length === 2 && figure.info.contrast === null && !/differ/.test(figure.says) && /The variances of moving and static are not compared: no material was measured in both\.|The variances of static and moving are not compared: no material was measured in both\./.test(figure.note)), figures[0].figure.note);
  }
  const several = await pw.assessSpectralPrecision(...input, { model: [[1, 0], [0, 1]], numSimulations: 0 });
  const [of] = (await pw.writeSpectralPrecisionReport(several, { includePlots: true })).figures;
  check("several predictions: the plan of the first, as PATworks draws it, and the caption says so", /; the plan is that of .+, those of the other responses are in planning\.csv$/.test(of.caption) && near(planOf(of.figure), several.planning.filter(({ condition, quantity }) => condition === "static" && quantity === several.planning[0].quantity).map(({ sd }) => sd)), of.caption);
}
{
  // plotsAndCSVDescribeTheSamePairs of PairedWorkflowReportTest.m
  const trio = new Dataset({ X: Float64Array.of(1, 1, 2, 1, 3, 1), axis: Float64Array.of(1, 2), ids: ["a", "b", "c"], y: Float64Array.of(3, 4, 5) });
  const guess = (list, ids = trio.ids) => ({ ids, values: Float64Array.from(list) });
  const compared = await pw.pairedModelComparison(trio, guess([4, 5, 5]), guess([7, 4, 3], ["c", "b", "a"]), { responseNames: ["A<B"], batches: ["X", "X", "Y"], bootstrapUnit: "batch", numBootstraps: 100 });
  const report = await pw.writePairedModelReport(compared, { title: "A < B", includePlots: true });
  same("comparison: the two halves of PATworks' picture for each response", told(report), ["Paired errors for A<B | 60", "Change in prediction error for A<B | 80"]);
  same("... after the intervals, before the list of tables", [headingsOf(report), report.html.split("</figure>\n<h2>").at(-1).split("<")[0]], [["Paired uncertainty", "Paired uncertainty"], "Evidence tables"]);
  check("... the errors and the change per batch that PATworks' test states", near(report.figures[0].figure.tables[0].columns[3].values, [1, 1, 0]) && near(report.figures[0].figure.tables[0].columns[4].values, [0, 0, 2]) && values(report.figures[1].figure, "ΔRMSE").sort((a, b) => a - b).join() === "-1,2" && report.figures.every(({ figure }) => faultOf(figure) === null), JSON.stringify(report.figures.map(({ figure }) => figure.tables[0].columns.map((one) => [one.name, Array.from(one.values)]))));
  const bare = pw.writePairedModelReport(compared, { title: "A < B" });
  check("... every other line as it was, the tables inside the page, and the names as text", linesOf(bare.html).every((line) => report.html.includes(line)) && holds(report, bare.tables) && report.files["comparison.html"] === report.html && report.html.includes("Paired errors for A&lt;B") && report.name === "comparison.html" && !bare.figures.length && !(bare instanceof Promise));
  const empty = new Dataset({ X: Float64Array.of(0, 1, 1, 0), axis: Float64Array.of(1, 2), ids: ["x", "y"], y: Float64Array.of(NaN, 1) });
  const none = guess([NaN, NaN], ["x", "y"]);
  const without = await pw.writePairedModelReport(await pw.pairedModelComparison(empty, none, none), { includePlots: true });
  check("a response without a usable pair has none (reportsMissingResponseWithoutFigure)", !without.figures.length && !without.notShown.length && without.html.includes("Evidence tables"));
  for (const write of [pw.writePairedModelReport, pw.writeSpectralPrecisionReport]) {
    const answer = await refusal(() => write(compared, { includePlots: "yes" }));
    check("includePlots that is no yes or no: refused", /INVALID_OPTION: includePlots .*must be true or false/.test(answer), answer);
  }
}

console.log("\nThe report of a validation\n");
{
  const { writeValidationReport } = pw;
  const rows = (report, name) => rowsOf(report.files[name]);
  const batches = cal.ids.map((_, i) => `B${i % 4}`);
  const report = await writeValidationReport(crossValidation, cal, { batches, groups: batches, includePlots: true });
  const [splits, residuals] = report.figures.map(({ figure }) => figure);
  same("the map of the splits and the residuals, as validationDiagnostics.m has them", told(report), ["Validation split membership and sample coverage | 100", "Scan residuals for Original extract | 80"]);
  same("... each in its section", headingsOf(report), ["Validation splits", "Statistics per scan and specimen"]);
  check("... which the page can draw, and nothing is missing", report.figures.every(({ figure }) => faultOf(figure) === null) && !report.notShown.length);
  const members = new Map(rows(report, "membership.csv").map((row) => [`${row.Fold} ${row.SampleID}`, row.Role]));
  const { columns, values: codes } = splits.tables[0].matrix;
  const ids = values(splits, "Sample");
  check("the map has each sample in each split as membership.csv says", codes.length === 200 && codes.every((code, k) => ["", "train", "test"][code] === members.get(`${(k % columns.length) + 1} ${ids[Math.floor(k / columns.length)]}`)) && near(values(splits, "Times tested"), ids.map((id) => rows(report, "samples.csv").find((row) => row.SampleID === id).TestAppearances)));
  check("... the samples batch by batch, and the batches that the folds divide counted", new Set(ids.slice(0, 10).map((id) => batches[cal.ids.indexOf(id)])).size === 1 && splits.info.sharedGroups.every((count) => count > 0), String(splits.info.sharedGroups));
  const predictions = rows(report, "predictions.csv");
  check("the residuals are those of predictions.csv, by the names of the samples, and their error that of scan-statistics.csv", near(values(residuals, "Residual"), predictions.map((row) => row.Predicted1 - row.Observed1)) && values(residuals, "Sample").join() === predictions.map((row) => row.SampleID).join() && values(residuals, "Batch").join() === predictions.map((row) => row.Batch).join() && near(values(residuals, "RMSE", 1), rows(report, "scan-statistics.csv").map((row) => row.RMSE)));
  const { Diagnostics } = JSON.parse(report.files["validation.json"]);
  same("validation.json names their numbers", [Diagnostics.SplitFigureData, Diagnostics.ResidualFigureData], report.figures.map(({ dataFiles }, k) => (k ? [dataFiles[0]] : dataFiles[0])));
  const [bare, plain] = [await writeValidationReport(crossValidation, cal, { batches, groups: batches }), await writeValidationReport(crossValidation, cal)];
  check("without includePlots none, no word of it, and every table as with them", !bare.figures.length && !bare.notShown.length && !/<figure|Validation splits/.test(bare.html) && bare.tables.every((name) => bare.files[name] === report.files[name]) && bare.tables.join() === report.tables.join() && !("SplitFigureData" in JSON.parse(bare.files["validation.json"]).Diagnostics) && !("Diagnostics" in JSON.parse(plain.files["validation.json"])));
  const twice = await pw.makeSplits(40, { method: "kfold", numFolds: 4, numRepeats: 2 });
  const repeated = await writeValidationReport(await pw.crossValidate(template, cal, { splits: twice }), cal, { splits: twice, includePlots: true });
  check("samples that were tested twice: all folds in one panel, each point under its sample; the splits by repeat and fold", repeated.figures[1].figure.panels.length === 1 && repeated.figures[1].figure.panels[0].title.startsWith("All held-out folds  (n = 80)") && repeated.figures[0].figure.tables[0].matrix.columns.slice(3, 5).join() === "R1 / F4,R2 / F1", JSON.stringify([repeated.figures[1].figure.panels[0].title, repeated.figures[0].figure.tables[0].matrix.columns]));
  const nested = await writeValidationReport(await pw.nestedValidate((train, inner) => pw.gridSearch(({ k }) => pipeline(snv(), pls({ components: k })), { k: [1, 2] }, train, inner), cal, { folds: 4 }), cal, { includePlots: true });
  check("a nested run: its outer splits", nested.figures[0].figure.info.numSplits === 4 && nested.figures.length === 2, told(nested).join());
  const classes = await writeValidationReport(await pw.crossValidate(pipeline(snv(), pw.plsda({ components: 2 })), classCal, folds), classCal, { includePlots: true });
  const design = JSON.parse(classes.files["validation.json"]).Diagnostics;
  check("classes: the splits alone (numericClassificationPlotsOnlyTheDesign)", told(classes).join() === "Validation split membership and sample coverage | 100" && design.SplitFigureData === "figure-01-data.csv" && !design.ResidualFigureData.length && !design.ScanStatistics && !classes.html.includes("Statistics per scan"));
  const both = (d) => { const { y, responseName, responseUnit, ...rest } = d; return new Dataset({ ...rest, Y: Float64Array.from({ length: 2 * d.rows }, (_, k) => (k % 2 ? 60 - 2 * y[k >> 1] : y[k >> 1])), responseNames: ["Extract", "Water"], responseUnits: ["% Plato", "%"] }); };
  same("several responses: residuals of each", told(await writeValidationReport(await pw.crossValidate(template, both(cal), folds), both(cal), { includePlots: true })).slice(1), ["Scan residuals for Extract | 80", "Scan residuals for Water | 80"]);
}

console.log("\nThe report of a finished PLS model\n");
{
  const { writeModelReport } = pw;
  const report = await writeModelReport(fitted, cal, test, { crossValidation, includeValidationPlots: true });
  const [predicted, relations] = report.figures.map(({ figure }) => figure);
  same("PATworks' figures with its captions: a response, and the inner relations", told(report), ["Observed and predicted Original extract | 60", "Observed-response inner relations; lines fitted on calibration only | 100"]);
  same("... each in its section", headingsOf(report), ["Errors", "Model"]);
  check("... which the page can draw, and nothing is missing", report.figures.every(({ figure }) => faultOf(figure) === null) && !report.notShown.length);
  const [ofCal, ofTest] = [await fitted.predict(cal), await fitted.predict(test)];
  check("the predictions are those of the model, set by set, and the errors those of metrics.csv", near(values(predicted, "Predicted"), [...ofCal.values, ...ofTest.values]) && near(values(predicted, "Reference"), [...cal.y, ...test.y]) && values(predicted, "Set").slice(39, 41).join() === "calibration,test" && near(values(predicted, "RMSE", 1), report.metrics.map(({ RMSE }) => RMSE)));
  const scores = [await fitted.plsInnerRelations(cal, { components: [1, 2, 3, 4] }), await fitted.plsInnerRelations(test, { components: [1, 2, 3, 4] })];
  check("the scores are those of plsInnerRelations(), and the line of each component goes through the calibration samples", [["xScores", "t"], ["yScores", "u"]].every(([key, name]) => [0, 1, 2, 3].every((c) => near(values(relations, `${name}${c + 1}`), scores.flatMap((relation) => relation[key].map((row) => row[c]))))) && relations.info.lineOf === "fitted", JSON.stringify(relations.tables.map(({ columns }) => columns.map(({ name }) => name))));
  const json = JSON.parse(report.files["report.json"]);
  same("report.json names the components, what a Y score is, and their numbers", [json.InnerRelationComponents, json.InnerRelationDefinition, json.FigureData], [[1, 2, 3, 4], scores[0].scoreDefinition, report.figures.map(({ dataFiles }) => dataFiles[0])]);
  const { validation } = report;
  check("includeValidationPlots: the page of the cross-validation has its own, to be saved with them", validation.figures.length === 2 && validation.html === report.files["validation.html"] && validation.figures.flatMap(({ dataFiles }) => dataFiles).every((name) => validation.files[name] === report.files[`validation-${name}`]) && !(await writeModelReport(fitted, cal, null, { crossValidation })).validation.figures.length);
  const few = await writeModelReport(fitted, cal, null, { maxPlotComponents: 2 });
  check("maxPlotComponents: so many of the first; without a test set the calibration alone", few.figures[1].figure.panels.length === 2 && values(few.figures[0].figure, "Set").every((one) => one === "calibration") && values(few.figures[1].figure, "Sample").length === 40 && !("validation" in few));
  const six = await writeModelReport(await pipeline(snv(), pls({ components: 8 })).fit(cal), cal, null);
  check("... six where nobody says", six.figures[1].figure.panels.length === 6);
  const both = (d) => { const { y, responseName, responseUnit, ...rest } = d; return new Dataset({ ...rest, Y: Float64Array.from({ length: 2 * d.rows }, (_, k) => (k % 2 ? 60 - 2 * y[k >> 1] : y[k >> 1])), responseNames: ["Extract", "Water"], responseUnits: ["% Plato", "%"] }); };
  const pair = await writeModelReport(await template.fit(both(cal)), both(cal), both(test));
  const relation = await pw.plots.innerRelation(await template.fit(both(cal)), both(cal), { components: [1, 2, 3, 4] });
  check("several responses: a figure of each, in its unit, and the inner relations of all together", told(pair).join() === "Observed and predicted Extract | 60,Observed and predicted Water | 60,Observed-response inner relations; lines fitted on calibration only | 100" && near(values(pair.figures[1].figure, "Reference"), [...cal.y, ...test.y].map((v) => 60 - 2 * v)) && pair.figures[1].figure.panels[0].x.label.includes("Water (%)") && !pair.notShown.length && values(pair.figures[2].figure, "Sample").length === 60 && ["t1", "u1", "t4", "u4"].every((name) => near(values(pair.figures[2].figure, name).slice(0, 40), values(relation, name))), JSON.stringify([told(pair), pair.notShown]));
  const own = await writeModelReport(fitted, both(cal), both(test)).then(() => "taken", (error) => error.message);
  check("a model of a response that the samples do not have is refused as before", /no response "Original extract"/.test(own), own);
  const one = await writeModelReport(await template.fit(both(cal).response("Water")), both(cal), both(test));
  check("... one of those they have: both figures, of that one", one.figures.length === 2 && near(values(one.figures[0].figure, "Reference").slice(0, 40), Array.from(cal.y, (v) => 60 - 2 * v)), JSON.stringify(one.notShown));
  const others = await writeModelReport(fitted, test, cal.take([0, 1, 2, 3, 4]));
  check("rows that the model was not fitted on, given as calibration: the line through these alone", values(others.figures[1].figure, "Sample").join() === test.ids.join(), values(others.figures[1].figure, "Sample").join());
  const shifting = Object.assign(await template.fit(cal), { predict: async (d) => { const p = await fitted.predict(d); return { ...p, values: p.values.map((v) => v + d.rows / 1000) }; } });
  check("a model that looks at all samples of a call together: the calibration samples alone", values((await writeModelReport(shifting, cal, test)).figures[1].figure, "Sample").length === 40);
  const blind = await writeModelReport(fitted, cal, twins[1], hidden);
  check("held back: the figures of the calibration samples, and no trace of the test set in them", told(blind).length === 2 && values(blind.figures[0].figure, "Sample").join() === cal.ids.join() && values(blind.figures[1].figure, "Sample").join() === cal.ids.join() && !(await leaksOf((twin) => writeModelReport(fitted, cal, twin, hidden))).length && (await leaksOf((twin) => writeModelReport(fitted, cal, twin, { confirmation: { testResultsShown: true } }))).length === 2);
  for (const [what, options, words] of [
    ["includeValidationPlots without a cross-validation", { includeValidationPlots: true }, /patworks:validation:ValidationEvidence.*includeValidationPlots/],
    ["no component", { maxPlotComponents: 0 }, /INVALID_OPTION: maxPlotComponents/],
    ["more components than a figure has panels", { maxPlotComponents: 13 }, /INVALID_OPTION: maxPlotComponents .*from 1 to 12/],
  ]) {
    const answer = await refusal(() => writeModelReport(fitted, cal, null, options));
    check(`${what}: refused`, words.test(answer), answer);
  }
}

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
  const twice = await pw.report.withFigures(whole, [{ figure, caption: "One more" }]);
  check("... after figures that are there it counts on, before the provenance", twice.figures.at(-1).id === "figure-17" && times(twice.html, "<style>") === times(whole.html, "<style>") && twice.html.indexOf('id="figure-17"') < twice.html.indexOf("<h2>Provenance</h2>") && twice.html.indexOf('id="figure-17"') > twice.html.indexOf("<h2>Uncertainty</h2>") && twice.metrics === whole.metrics);
  const again = await pw.report.withFigures(more, [{ figure, caption: "Later" }]);
  check("... a second time: into the same section, which is in the contents once", times(again.html, 'id="section-figures"') === 1 && times(again.html, 'href="#section-figures"') === 1 && again.figures.length === 3 && again.html.split('<section id="section-figures">')[1].split("</section>")[0].includes('id="figure-3"') && more.html.split("\n").every((line) => again.html.includes(line)) && again.files["report.html"] === again.html);
  const written = await calibration(fitted, cal, null, { sections: ["summary"] });
  const frozen = Object.freeze({ ...written, files: Object.freeze(written.files) });
  const onFrozen = await pw.report.withFigures(frozen, [{ figure }]).catch((error) => ({ files: {}, fault: error.message }));
  check("... to a report whose files a script froze: a new one, whose files can be changed", !onFrozen.fault && onFrozen.files["report.html"] === onFrozen.html && onFrozen.html !== frozen.html && frozen.files["report.html"] === frozen.html && Object.values(Object.getOwnPropertyDescriptors(onFrozen.files)).every(({ configurable }) => configurable), onFrozen.fault);
  const blind = await pw.report.withFigures(await calibration(fitted, cal, test, { sections: ["summary"], ...hidden }), [{ figure }]);
  check("... in a report that holds results back it says that it cannot tell what they show", seen(blind.html).includes("Whether they show any of them, the report cannot tell.") && !seen(twice.html).includes("cannot tell"));

  const scans = { X: Float64Array.from({ length: 16 }, (_, k) => 1 + 0.1 * Math.sin(k * 3 + (k >> 2))), rows: 8, cols: 2 };
  const precision = await pw.assessSpectralPrecision(scans, { Material: Array(8).fill("m"), Preparation: ["1", "1", "2", "2", "3", "3", "4", "4"] }, { numSimulations: 0 });
  const older = pw.writeSpectralPrecisionReport(precision);
  const drawn = await pw.report.withFigures(older, [{ figure: await pw.plots.spectralPrecision(precision), caption: "By source" }]);
  check("the older writers too: writeSpectralPrecisionReport()", drawn.html.includes('</section>\n<h2>Evidence and settings</h2>') && drawn.files["index.html"] === drawn.html && drawn.figures.length === 1 && times(drawn.html, "<style>") === 2, drawn.html.slice(-400));
  for (const [what, run, words] of [
    ["a report that is still being made", () => pw.report.withFigures(calibration(fitted, cal, test), [{ figure }]), /INVALID_INPUT.*write await/],
    ["a builder", async () => pw.report.withFigures(await pw.report.create("a"), [{ figure }]), /give its content\(\)/],
    ["no figures", () => pw.report.withFigures(small, []), /patworks:report:Figure/],
    ["a figure by itself", () => pw.report.withFigures(small, [figure]), /patworks:report:Figure.*a figure by itself/],
    ["another option", () => pw.report.withFigures(small, [{ figure, title: "a" }]), /INVALID_OPTION.*title/],
  ]) {
    const answer = await refusal(run);
    check(`${what}: refused`, words.test(answer), answer);
  }
}
await without("plots.js", async (other) => {
  const data = other.datasets.fromJSON(JSON.parse(readFileSync(new URL("../web/data/beer.json", import.meta.url), "utf8")));
  const model = await other.pipeline(other.snv(), other.pls({ components: 2 })).fit(data.role("calibration"));
  const report = await other.report.calibration(model, data.role("calibration"), data.role("test"));
  check("where the file that makes the figures does not load: the report without them, and once why", !report.figures.length && report.metrics.length === 2 && report.notShown.length === 1 && report.notShown[0].item === "Figures" && /did not load; is the device offline\?/.test(report.notShown[0].reason) && !report.warnings.length, JSON.stringify(report.notShown));
  const method = await other.writeMethodPerformanceReport(assessed);
  check("... and so of a method's performance, whose page says it", !method.figures.length && method.notShown.length === 1 && /did not load; is the device offline\?/.test(method.notShown[0].reason) && seen(method.html).includes(method.notShown[0].reason) && method.tables.length === 14, JSON.stringify(method.notShown));
});

finish();
