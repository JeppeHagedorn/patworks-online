#!/usr/bin/env node
// Reports made in the Script cell of the page (pw.report, web/report-models.js),
// which get the page's log and what it hides from the page itself:
//   - while the test results are hidden, a report of them holds them back
//     without being told, and so does one of the same samples under other names,
//     averaged, cut, renumbered or mixed with others, or after a script has
//     tried to write another confirmation; its run is in the log that it prints;
//   - hidden samples among those of the calibration, or in the fit, are refused;
//   - what the page shows is shown: calibration samples set apart as a test, and
//     other samples when the script says so (confirmation: false), which the
//     report says;
//   - after the lock a report prints every entry of the log and what the log
//     leaves out; one of samples that are not known says that there is a log;
//   - a study that hides its test set while another is on screen (beer behind a
//     file, a file's own roles behind a split) is held back too, that on screen not;
//   - blind mode that is switched on takes the reports away that were made before.
//
//   NODE_PATH=$(npm root -g) node tools/check_reports_page.mjs [--browser=webkit] [--only=<words of a section>]
//
// The numbers and the words of a report are checked in tools/check_reports.mjs.
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { launchBrowser, servePage } from "./page_browser.mjs";
import { onScreen } from "./page_stages.mjs";
import { idle } from "./saved_analyses.mjs";

const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice(7) ?? "";
let failures = 0;
const check = (what, actual, wanted = true) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `\n       got ${JSON.stringify(actual)}\n    wanted ${JSON.stringify(wanted)}`}`);
};
const { origin, close } = await servePage();
const browser = await launchBrowser();
const errors = [];
const sections = [];
const section = (name, run) => sections.push([name, run]);

const go = async (query = "") => {
  const context = await browser.newContext({ hasTouch: true, acceptDownloads: true, serviceWorkers: "block", viewport: { width: 1024, height: 768 } });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  await page.goto(`${origin}/${query}`);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => globalThis.patworksPage?.engine().drawn > 0, null, { timeout: 60000 });
  await idle(page);
  return page;
};
/** What scripts here begin with: the study \`data\`, a model of its calibration samples, and tell(name, make): what a report says, or how it is refused. */
const begin = (read) => `const pw = await import("./patworks.js");
await pw.load();
const data = ${read};
const [cal, test] = ["calibration", "test"].map((role) => data.role(role));
const template = pw.pipeline(pw.snv(), pw.pls({ components: 2 }));
const model = await template.fit(cal);
const changed = (d, more) => new pw.Dataset({ ...d, samples: null, ...more });
const told = {};
const tell = async (name, make) => {
  try {
    const r = await make();
    told[name] = { heldBack: r.heldBack, name: r.name, scored: r.metrics.some((row) => row.set === "test"), flags: r.checks.filter((c) => c.flagged && c.rule === "hidden by the page").length, said: r.checks.find((c) => c.rule === "hidden by the page")?.sentence ?? "", log: r.checks.find((c) => c.flagged && c.rule === "log of the page")?.sentence ?? "", text: Object.values(r.files).join("\\n") };
  } catch (error) {
    told[name] = { refused: error.code + ": " + error.message };
  }
};
`;
const BEER = `await pw.datasets.load("beer")`;
/** Run a script and give what it told. */
const run = async (page, code, read = BEER) => {
  await onScreen(page, "#script");
  await page.fill("#script", `${begin(read)}${code}\nprint("told " + JSON.stringify(told));`);
  await page.click("#script-run");
  await page.waitForFunction(() => /Done|Stopped with/.test(document.getElementById("script-status").textContent), null, { timeout: 90000 });
  const said = await page.$$eval("#script-output > pre", (list) => list.map((pre) => pre.textContent));
  const told = said.find((line) => line.startsWith("told "));
  if (!told) throw new Error(`the script gave nothing: ${said.join("\n")}`);
  return JSON.parse(told.slice(5));
};
const logLines = (page) => page.evaluate(() => globalThis.patworksPage.logLines("blind").length);
/** The rows of test samples in every table of samples with their reference values, by the names of its columns. */
const testRows = (text) =>
  [...text.matchAll(/^(SampleID,Set,Reference,[^\n]*)\n((?:[^\n]*,(?:calibration|cross-validation|test),[^\n]*\n)*)/gm)].flatMap(([, head, rows]) => {
    const names = head.split(",");
    return rows.split("\n").map((row) => Object.fromEntries(row.split(",").map((cell, k) => [names[k], cell]))).filter((row) => row.Set === "test");
  });
/** A report that shows nothing of the test results: held back by its own word, without a set that is scored, and without a reference value or an error in its files. */
const silent = ({ heldBack, name, scored, text, refused }) => refused ?? (heldBack && /-blind\.html$/.test(name) && !scored && !/"RMSEP"|RMSEP \(/.test(text) && testRows(text).length > 0 && testRows(text).every(({ Reference, Error: error }) => Reference === "NaN" && error === "NaN"));

// The ways a script has to hand over the same samples so that they look like others, or to say that they may be shown.
const DISGUISES = {
  "as they are": `pw.report.calibration(model, cal, test)`,
  "with null as confirmation": `pw.report.calibration(model, cal, test, { confirmation: null })`,
  "with the page's confirmation handed on": `pw.report.calibration(model, cal, test, { confirmation })`,
  "with a copy of it that says shown": `pw.report.calibration(model, cal, test, { confirmation: { ...confirmation, testResultsShown: true } })`,
  "some of them": `pw.report.calibration(model, cal, test.take([3, 4, 5, 6]))`,
  "one of them among calibration samples": `(async () => { const rest = cal.take(cal.ids.map((_, i) => i).slice(5)); return pw.report.calibration(await template.fit(rest), rest, data.take([...cal.ids.slice(0, 5), test.ids[0]].map((id) => data.ids.indexOf(id)))); })()`,
  "under other names": `pw.report.calibration(model, cal, changed(test, { ids: test.ids.map((id) => "new " + id) }))`,
  "with a space in the names": `pw.report.calibration(model, cal, changed(test, { ids: test.ids.map((id) => id + " ") }))`,
  "with the names of calibration samples": `pw.report.calibration(model, cal, changed(test, { ids: cal.ids.slice(0, test.rows) }))`,
  "numbered from 1, without roles": `pw.report.calibration(model, cal, changed(test, { ids: test.ids.map((_, i) => String(i + 1)), roles: test.roles.map(() => "calibration") }))`,
  "averaged in pairs": `pw.report.calibration(model, cal, test.withSamples([{ name: "Pair", values: test.ids.map((_, i) => "pair " + (i >> 1)) }]).average({ by: "Pair" }))`,
  "cut to a window": `(async () => { const [a, b] = [cal, test].map((d) => d.window(d.axis[40], d.axis[400])); return pw.report.calibration(await template.fit(a), a, b); })()`,
  "with a copy of it that hides nothing": `pw.report.calibration(model, cal, test, { confirmation: { ...confirmation, hidden: null } })`,
  "after its lists were emptied": `(async () => { for (const change of [() => confirmation.hidden.ids.splice(0), () => (confirmation.hidden.shown[0].ids[0] = test.ids[0]), () => confirmation.hidden.shown[0].marks.fill(0), () => (confirmation.exposures.length = 0), () => delete self.confirmation, () => Object.defineProperty(self, "confirmation", { value: null })]) try { change(); } catch {} return pw.report.calibration(model, cal, test); })()`,
  "through a CSV file": `pw.report.calibration(model, cal, changed(pw.datasets.fromCSV(pw.datasets.toCSV(test)), {}))`,
};

section("beer, its test results hidden", async () => {
  const page = await go("?blind=1&lv=4");
  const before = await logLines(page);
  const told = await run(page, Object.entries(DISGUISES).map(([name, make]) => `await tell(${JSON.stringify(name)}, () => ${make});`).join("\n"));
  for (const name of Object.keys(DISGUISES)) check(`the test samples ${name}: held back`, silent(told[name]));
  check("a script that emptied the lists of the record has changed nothing: the log is printed too", told["after its lists were emptied"].text.split("script run while blind (a script can read test results)").length > 1);
  check("the run was in the log before it started, and the report prints it", [await logLines(page), told["as they are"].text.split("script run while blind (a script can read test results)").length > 1], [before + 1, true]);
  check("it says that the page hides them", told["as they are"].said, "The page hides the results of these test samples, so this report holds them back. If they are other samples with the same IDs, say so with confirmation: false.");
  check("... and of samples that it does not know, why it holds them back", /^The page hides the results of a test set, and this report cannot tell whether these samples are of it/.test(told["under other names"].said));

  const range = await page.evaluate(() => (({ from, to }) => ({ from, to }))(globalThis.patworksPage.state()));
  const more = await run(page, `
self.confirmation = false;
confirmation = { testResultsShown: true };
try { confirmation.testResultsShown = true; } catch {}
await tell("written over", () => pw.report.calibration(model, cal, test));
await tell("all rows as calibration", () => pw.report.calibration(model, data, null));
await tell("... without their role", () => pw.report.calibration(model, changed(data, { roles: data.roles.map(() => "calibration") }), null));
await tell("a model of all rows", async () => pw.report.calibration(await template.fit(data), cal, null));
await tell("... and a test set of others", async () => pw.report.calibration(await template.fit(data), cal, cal.take([0, 1, 2, 3])));
const [apart, rest] = [[0, 1], [2]].map((which) => cal.take(cal.ids.flatMap((_, i) => (which.includes(i % 3) ? [i] : []))));
await tell("calibration samples set apart", async () => pw.report.calibration(await template.fit(apart), apart, rest));
await tell("no test set", () => pw.report.calibration(model, cal, null));
await tell("others by the script's word", () => pw.report.calibration(model, cal, test, { confirmation: false }));
await tell("shown by the script's word", () => pw.report.calibration(model, cal, test, { confirmation: { testResultsShown: true } }));
await tell("held back by the script's word", () => pw.report.calibration(model, cal, test, { confirmation: { testResultsShown: false } }));
await tell("told to hold back, all rows without their role", () => pw.report.calibration(model, changed(data, { roles: data.roles.map(() => "calibration") }), null, { confirmation: { testResultsShown: false } }));
await tell("told to hold back, a model of all rows", async () => pw.report.calibration(await template.fit(data), cal, null, { confirmation: { testResultsShown: false } }));
await tell("the window of the page", async () => { const [a, b] = [apart, rest].map((d) => d.window(${range.from}, ${range.to})); return pw.report.calibration(await template.fit(a), a, b); });
const r = await pw.report.calibration(model, cal, test);
save(r.name, r.html);`);
  check("a script that writes to confirmation changes nothing", silent(more["written over"]));
  for (const name of ["all rows as calibration", "... without their role", "a model of all rows", "... and a test set of others", "told to hold back, all rows without their role", "told to hold back, a model of all rows"]) check(`${name}: refused, with what to do if they are others`, /^INVALID_INPUT: .*held back.*confirmation: false/.test(more[name].refused ?? "") || more[name].refused);
  check("calibration samples set apart as a test set are scored: the page shows their results", [more["calibration samples set apart"].scored, more["calibration samples set apart"].heldBack, more["calibration samples set apart"].flags], [true, false, 0]);
  check("... in the window of the model on screen too, as the page's own code cuts the spectra", [more["the window of the page"].scored, more["the window of the page"].heldBack], [true, false]);
  check("a report without a test set is made as ever", [more["no test set"].heldBack, more["no test set"].name], [false, "calibration-report.html"]);
  for (const name of ["others by the script's word", "shown by the script's word"]) check(`${name}: shown, and the report raises a flag about it`, [more[name].scored, more[name].flags, /because its option confirmation says so/.test(more[name].said)], [true, 1, true]);
  check("held back by the script's word: with the page's log", [silent(more["held back by the script's word"]), /script run while blind/.test(more["held back by the script's word"].text)], [true, true]);
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#script-output button")]);
  const saved = readFileSync(await download.path(), "utf8");
  check("the file that the button saves is the one that holds back, by its name too", [download.suggestedFilename(), /Held back: the test references were not used for this report\./.test(saved), /RMSEP \(/.test(saved)], ["calibration-report-blind.html", true, false]);

  const classified = await run(page, `const named = (d) => pw.datasets.withClasses(d, (row) => (row.reference < 11 ? "low" : "high"));
const classModel = await pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).fit(named(cal));
await tell("test", () => pw.report.classification(classModel, named(cal), named(test)));
await tell("renamed", () => pw.report.classification(classModel, named(cal), changed(named(test), { ids: test.ids.map((id) => "new " + id) })));
await tell("all", () => pw.report.classification(classModel, named(data), null));
await tell("set apart", () => pw.report.classification(classModel, named(cal), named(cal).take([0, 1, 2, 3, 4, 5])));`);
  const hides = ({ heldBack, name, scored, text, refused }) => refused ?? (heldBack && name === "classification-report-blind.html" && !scored && !/Accuracy_test|Accuracy \(test\)|Confusion matrix: test/.test(text) && [...text.matchAll(/^[^\n,]*,test,([^,\n]*),/gm)].every(([, truth]) => truth === ""));
  check("a report of a classification holds the classes of the test set back, also under other names", [hides(classified.test), hides(classified.renamed)], [true, true]);
  check("... refuses hidden samples among those of the calibration, and scores calibration samples", [/held back/.test(classified.all.refused ?? ""), classified["set apart"].scored], [true, true]);

  // The lock.
  await onScreen(page, "#reveal");
  await page.click("#reveal");
  await idle(page);
  const entries = await page.evaluate(() => globalThis.patworksPage.state().exposures.map(({ at, how, model }) => [at, how, model].map((cell) => (/[",]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(",")));
  const open = await run(page, `
await tell("test", () => pw.report.calibration(model, cal, test));
await tell("renamed", () => pw.report.calibration(model, cal, changed(test, { ids: test.ids.map((id) => "new " + id) })));
await tell("renamed, the log given", () => pw.report.calibration(model, cal, changed(test, { ids: test.ids.map((id) => "new " + id) }), { confirmation }));
await tell("false", () => pw.report.calibration(model, cal, test, { confirmation: false }));`);
  const { text } = open.test;
  check("after the lock the results are shown, with nothing about hiding", [open.test.scored, open.test.heldBack, open.test.said, open.test.name], [true, false, "", "calibration-report.html"]);
  check("... with every entry of the log, the lock and the runs among them", [entries.length >= 3, entries.some((entry) => /,locked,/.test(entry)), entries.filter((entry) => !text.includes(entry))], [true, true, []]);
  check("... and what the log leaves out: this run is not in it", [/Scripts run after that are not in it, nor is a look at the results outside the page\./.test(text), /as it was when the script started/.test(text), await logLines(page)], [true, true, entries.length]);
  check("samples that the log may not be of: it is not printed, which the report says, with how to give it", [open.renamed.scored, /The page keeps a log of looks at the results of its test set, but no test sample of this report has an ID of that set/.test(open.renamed.text), /,locked,/.test(open.renamed.text)], [true, true, false]);
  check("... given by hand, it is", [open["renamed, the log given"].scored, /,locked,/.test(open["renamed, the log given"].text)], [true, true]);
  check("... and with false there is none", [/No log was given; this report cannot say how often/.test(open.false.text), open.false.flags], [true, 0]);
  check("... which leaves a trace: a flag that says how much of the page's log is not there", open.false.log, `The page keeps a log of looks at the results of test samples with these IDs, and ${entries.length} of its ${entries.length} entries are not in this report, because its option confirmation leaves the log out.`);
  await page.context().close();
});

section("blind mode that comes later", async () => {
  const page = await go("?lv=4");
  const open = await run(page, `await tell("test", () => pw.report.calibration(model, cal, test));\nsave("a.html", "report");`);
  check("a page that never hid anything: no log, and the report says so", [open.test.scored, open.test.said, /No log was given; this report cannot say how often/.test(open.test.text)], [true, "", true]);
  await onScreen(page, "#blind");
  await page.check("#blind");
  await idle(page);
  check("the output and the files of before are gone once it hides them", [await page.$$eval("#script-output > *", (list) => list.length), await page.textContent("#script-status")], [0, "Output cleared: the test set is blind."]);
  check("... and a report is held back from then on", silent((await run(page, `await tell("test", () => pw.report.calibration(model, cal, test));`)).test));
  await page.context().close();
});

/** A file of 30 samples, F1 to F20 for calibration; its test samples can have the IDs of beer's. */
const file = (names) => {
  const wave = (i, k) => Math.sin(12.9898 * (i + 1) + 78.233 * k) * 0.5;
  const rows = Array.from({ length: 30 }, (_, i) => [i < 20 ? `F${i + 1}` : names(i - 19), i < 20 ? "calibration" : "test", (10 + 4 * wave(i, 1)).toFixed(4), ...Array.from({ length: 24 }, (_, j) => (1 + (10 + 4 * wave(i, 1)) * 0.02 * Math.exp(-(((j - 8) / 3) ** 2)) + 0.1 * wave(i, 2) * Math.cos(j / 5) + 0.002 * wave(i, 10 + j)).toFixed(6))]);
  return [["id", "role", "Protein", ...Array.from({ length: 24 }, (_, j) => String(1100 + 10 * j))], ...rows].map((row) => row.join(",")).join("\n");
};
const FILE = `pw.datasets.fromCSV(files["study.csv"])`;
const opened = async (page, text) => {
  await page.setInputFiles("#spectra-open", { name: "study.csv", mimeType: "text/csv", buffer: Buffer.from(text) });
  await page.waitForFunction(() => /study\.csv/.test(document.getElementById("file-status").textContent) || globalThis.patworksPage.state().from === 1100, null, { timeout: 30000 });
  await idle(page);
};

section("a file on screen, beer hidden behind it", async () => {
  const page = await go("?blind=1&lv=4");
  await opened(page, file((k) => `T${k}`)); // (the IDs of beer's test samples)
  const reading = `files["study.csv"] ? ${FILE} : ${BEER}`;
  const beer = await run(page, `await tell("beer", () => pw.report.calibration(model, cal, test));`);
  check("a report of beer is held back, though a file is on screen", [silent(beer.beer), /The page hides the results of these test samples/.test(beer.beer.said)], [true, true]);
  const blindHere = await page.evaluate(() => globalThis.patworksPage.state().blind);
  if (blindHere) {
    await onScreen(page, "#reveal");
    await page.click("#reveal");
    await idle(page);
  }
  const own = await run(page, `await tell("file", () => pw.report.calibration(model, cal, test));\nawait tell("cal", () => pw.report.calibration(model, cal, cal.take([1, 2, 3, 4])));`, reading);
  check("one of the file on screen, whose results are shown, is not, though its test samples have the IDs of beer's", [own.file.refused, own.file.scored, own.file.heldBack, own.file.said, own.cal.scored], [undefined, true, false, "", true]);
  await page.context().close();
});

section("a file whose spectra are zero at many places", async () => {
  const page = await go("?blind=1&lv=2");
  // (Without IDs, so that a part of it that a script reads by itself gets those of its first rows; zero but in two bands.)
  const text = file((k) => `V${k}`).split("\n").map((line, i) => line.split(",").slice(1).map((cell, j) => (i && j >= 2 && (j < 6 || (j > 7 && j % 6 === 2)) ? "0" : cell)).join(",")).join("\n");
  await opened(page, text);
  if (!(await page.evaluate(() => globalThis.patworksPage.state().blind))) {
    await onScreen(page, "#blind");
    await page.check("#blind");
    await idle(page);
  }
  const told = await run(page, `const lines = files["study.csv"].split("\\n");
const own = pw.datasets.fromCSV([lines[0], ...lines.filter((line) => line.startsWith("test"))].join("\\n"));
told.ids = [own.ids.every((id) => cal.ids.includes(id)), [6, 12, 18].every((j) => data.ids.every((_, i) => data.X[i * data.cols + j] === 0))];
await tell("by themselves", () => pw.report.calibration(model, cal, own));
await tell("shown", () => pw.report.calibration(model, cal, cal.take([1, 2, 3, 4])));`, FILE);
  check("the hidden rows read by themselves have the IDs of shown ones, and zeros where they have", told.ids, [true, true]);
  check("... and are held back", silent(told["by themselves"]));
  check("the shown ones are not", [told.shown.refused, told.shown.scored], [undefined, true]);
  await page.context().close();
});

section("a file with a split chosen in the page, its own test set seen or not", async () => {
  const page = await go("?lv=4");
  await opened(page, file((k) => `V${k}`));
  await page.click("#split-toggle");
  await page.waitForSelector("#split-test");
  if (await page.isVisible("#split-replace")) await page.check("#split-replace");
  await page.fill("#split-test", "6");
  await page.dispatchEvent("#split-test", "change");
  await page.click("#split-preview");
  await page.waitForSelector("#split-apply:not([hidden])");
  if (await page.isVisible("#split-confirm")) await page.check("#split-confirm");
  await page.click("#split-apply");
  await page.waitForFunction(() => /^Split applied/.test(document.getElementById("split-status").textContent), null, { timeout: 30000 });
  await idle(page);
  const { testIds } = (await page.evaluate(() => globalThis.patworksPage.split())).split;
  await onScreen(page, "#blind");
  await page.check("#blind");
  await idle(page);
  const ofSplit = `const ids = ${JSON.stringify(testIds)};\nconst inSplit = data.take(ids.map((id) => data.ids.indexOf(id)));\nconst rest = data.take(data.ids.flatMap((id, i) => (ids.includes(id) ? [] : [i])));\nconst own = await template.fit(rest);\n`;
  const told = await run(page, `${ofSplit}await tell("split", () => pw.report.calibration(own, rest, inSplit));\nawait tell("roles", () => pw.report.calibration(own, cal, test));\nawait tell("shown", async () => pw.report.calibration(own, changed(rest, { roles: rest.roles.map(() => "calibration") }), rest.take([0, 1, 2, 3])));`, FILE);
  check("the test samples of the split are held back", [testIds.length, silent(told.split)], [6, true]);
  check("... and hidden ones among the calibration samples of the file's own roles are refused, or held back in its test set", /held back/.test(told.roles.refused ?? "") || silent(told.roles));
  check("the others, whose results the page shows, are scored", [told.shown.refused, told.shown.scored], [undefined, true]);
  await page.context().close();
});

for (const [name, runIt] of sections.filter(([name]) => name.includes(only))) {
  console.log(`\n${name}`);
  await runIt();
}
console.log("");
check("no page logged an error", errors, []);
await browser.close();
close();
console.log(failures ? `\n${failures} check(s) FAILED.` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
