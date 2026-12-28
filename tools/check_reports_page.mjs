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
//   - blind mode that is switched on takes the reports away that were made before;
//   - a report that is saved itself has its pictures in the file: PNG in the light
//     colours of a report whatever those of the page, and the file, opened by
//     itself without a network, asks for nothing, on paper too, of a model, a
//     validation, a method, a precision study, a comparison and a screen; a figure that cannot be
//     drawn leaves its reason; an output that is cleared meanwhile offers no file.
//
//   NODE_PATH=$(npm root -g) node tools/check_reports_page.mjs [--browser=webkit] [--only=<words of a section>]
//
// The numbers and the words of a report are checked in tools/check_reports.mjs.
// Exits non-zero on any failure.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserName, launchBrowser, servePage } from "./page_browser.mjs";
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

/** The buttons of the output, once none of them is drawing. */
const offered = async (page, count) => {
  await page.waitForFunction((n) => { const all = [...document.querySelectorAll("#script-output > button")]; return all.length === n && all.every((button) => !button.disabled); }, count, { timeout: 60000 });
  return page.$$eval("#script-output > button", (list) => list.map((button) => button.textContent));
};
const savedBy = async (page, k) => {
  const [download] = await Promise.all([page.waitForEvent("download"), page.click(`#script-output > button >> nth=${k}`)]);
  return readFileSync(await download.path(), "utf8");
};
/** A saved report opened by itself, without a network: what it asks for, and its pictures: { width, height (of the file), shown (its width on the page), alt, corner (the colour of its first pixel), inks (how many other colours it has, of some pixels) }. */
const openedAlone = async (html, { width = 768, scheme = "light" } = {}) => {
  const context = await browser.newContext({ viewport: { width, height: 1024 }, colorScheme: scheme, javaScriptEnabled: true });
  const page = await context.newPage();
  const asked = [];
  const said = [];
  page.on("console", (message) => said.push(message.text()));
  const folder = mkdtempSync(join(tmpdir(), "report-"));
  writeFileSync(join(folder, "report.html"), html);
  // (Playwright's WebKit opens no file while it is offline, "WebKit encountered an internal error": there the network goes once the file is open. What it asks for is counted from the start in every browser.)
  if (browserName !== "webkit") await context.setOffline(true);
  page.on("request", (request) => !/^(?:file|data):/.test(request.url()) && asked.push(request.url()));
  await page.goto(`file://${join(folder, "report.html")}`);
  await context.setOffline(true);
  const seen = await page.evaluate(async () => {
    const pictures = [];
    for (const image of document.querySelectorAll("img:not(.pw-paper)")) {
      await image.decode(); // (WebKit can draw one that is loaded and not yet decoded as nothing)
      const canvas = Object.assign(document.createElement("canvas"), { width: image.naturalWidth, height: image.naturalHeight });
      const c = canvas.getContext("2d");
      c.drawImage(image, 0, 0);
      const { data } = c.getImageData(0, 0, canvas.width, canvas.height);
      const colours = new Set();
      for (let k = 0; k < data.length; k += 4 * 7) colours.add(`${data[k]},${data[k + 1]},${data[k + 2]}`);
      pictures.push({ width: image.naturalWidth, height: image.naturalHeight, shown: Math.round(image.getBoundingClientRect().width), alt: image.alt, corner: [...data.slice(0, 4)].join(), inks: colours.size });
    }
    return { pictures, captions: [...document.querySelectorAll("figcaption")].map((node) => node.firstChild.textContent), sideways: document.documentElement.scrollWidth - innerWidth, ground: getComputedStyle(document.body).backgroundColor, ink: getComputedStyle(document.body).color, notes: [...document.querySelectorAll("figure > .pw-note")].map((node) => node.textContent) };
  });
  await page.emulateMedia({ media: "print" });
  // On paper each picture is whole on a page, one of them for each place, and its letters (12 px of a picture that is twice as sharp) can be read.
  await page.setViewportSize({ width: 964, height: 725 }); // (Letter across, less its margins)
  const { onPaper, letters, seenThere } = await page.evaluate(() => {
    const shown = [...document.images].filter((image) => image.getClientRects().length);
    return {
      onPaper: shown.every((image) => image.getBoundingClientRect().height <= (150.5 / 25.4) * 96) && [...document.querySelectorAll("figure")].every((node) => getComputedStyle(node).breakInside === "avoid" && [...node.querySelectorAll("img")].some((image) => shown.includes(image) && image.naturalWidth)),
      letters: Math.min(...shown.map((image) => (24 * 0.75 * image.getBoundingClientRect().width) / image.naturalWidth)),
      seenThere: shown.length,
    };
  });
  await context.close();
  rmSync(folder, { recursive: true });
  return { ...seen, onPaper, letters, seenThere, asked, said };
};

section("a report with its pictures", async () => {
  const context = await browser.newContext({ hasTouch: true, acceptDownloads: true, serviceWorkers: "block", viewport: { width: 768, height: 1024 }, colorScheme: "dark" });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  await page.goto(`${origin}/?lv=4`);
  await page.waitForFunction(() => globalThis.patworksPage?.engine().drawn > 0, null, { timeout: 60000 });
  await idle(page);
  const told = await run(page, `
const report = await pw.report.calibration(model, cal, test, { crossValidation: await pw.crossValidate(template, cal, { folds: 5 }) });
save(report.name, report);
save("text.html", report.html);
const named = (d) => pw.datasets.withClasses(d, (row) => (row.reference < 11 ? "low" : "high"));
save("classes.html", await pw.report.classification(await pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).fit(named(cal)), named(cal), named(test)));
const line = await pw.plots.spectra(cal.take([0, 1, 2]));
const mine = (await pw.report.create("Mine")).addSection("One").addFigure(line, { caption: '</figcaption><script>alert(1)</script><img src=x>"', width: 50 }).addFigure({ ...line, says: '"><img src=x onerror=alert(1)>' }).addFigure({ ...line, panels: [{ ...line.panels[0], marks: [{ mark: "sparkle<b>" }] }] }, { caption: "Not to be drawn" });
save("mine.html", mine.content());
told.figures = report.figures.map(({ caption, width, figure }) => ({ caption, width, says: figure.says }));`);
  const buttons = await offered(page, 4);
  check("a button for each, with its size once its pictures are there", [/^Save calibration-report\.html \([1-4]\.\d MB\)$/.test(buttons[0]), /^Save text\.html \(\d+ kB\)$/.test(buttons[1]), /^Save classes\.html \(\d+ kB\)$/.test(buttons[2]), /^Save mine\.html \(\d+ kB, 1 of 3 pictures missing\)$/.test(buttons[3])], [true, true, true, true]);
  const html = await savedBy(page, 0);
  check("the saved file has a PNG for every figure, and no sentence that one is missing", [(html.match(/<img src="data:image\/png;base64,iVBORw0KGgo/g) ?? []).length, /not in this copy|<!--/.test(html), /(?:src|href)="(?!data:|#)/.test(html)], [told.figures.length, false, false]);
  for (const [width, scheme] of [[768, "dark"], [390, "light"], [1024, "light"]]) {
    const { pictures, captions, sideways, ground, ink, notes, onPaper, asked, said } = await openedAlone(html, { width, scheme });
    check(`opened by itself at ${width} px, ${scheme}: asks for nothing, no sideways scroll, the pictures under their captions, light, each with something on it, twice as sharp as it is shown, on paper whole`, [asked, said, sideways, captions, notes, pictures.every(({ corner, inks, height }) => corner === "255,255,255,255" && inks > 8 && height > 400), pictures.every(({ width: own, shown }) => own >= 2 * shown && shown > Math.min(300, width - 80)), pictures.map(({ alt }) => alt), ground, ink, onPaper], [[], [], 0, told.figures.map(({ caption }) => caption), [], true, true, told.figures.map(({ caption, says }) => `${caption}. ${says}`), "rgb(248, 250, 252)", "rgb(22, 34, 45)", true]);
  }
  const text = await savedBy(page, 1);
  check("the text of a report, saved as text: without pictures, which it says", [/<img/.test(text), (text.match(/The picture is not in this copy of the report/g) ?? []).length], [false, told.figures.length]);
  const classes = await openedAlone(await savedBy(page, 2));
  check("a classification has its five", [classes.pictures.length, classes.pictures.every(({ inks }) => inks > 8), classes.captions[1]], [5, true, "Confusion matrix: calibration"]);
  const mine = await openedAlone(await savedBy(page, 3));
  check("one of a script's own: hostile texts are text, and a figure that cannot be drawn leaves its reason", [mine.pictures.length, mine.captions[0], mine.pictures[1].alt, mine.said, /^This picture could not be drawn: This figure cannot be drawn: there is no mark "sparkle<b>".* Its numbers are in figure-03-data\.csv\.$/.test(mine.notes[0])], [2, '</figcaption><script>alert(1)</script><img src=x>"', '"><img src=x onerror=alert(1)>', [], true]);

  const narrow = await openedAlone(`${await savedBy(page, 3)}`.replace("max-width:50%", "max-width:1%"), { width: 1024 });
  check("a figure that may take 1 % of the page keeps a width at which it can be read", narrow.pictures[0].shown >= 300, true);

  // Results that are hidden while the pictures of a report are drawn: its button goes with the output.
  const cleared = await page.evaluate(async (code) => {
    // (The answer of the worker is what starts the drawing: the output is cleared in the same moment.)
    const box = document.getElementById("script-output");
    const text = document.getElementById("script");
    text.value = code;
    text.dispatchEvent(new Event("input"));
    document.getElementById("script-run").click();
    await new Promise((done) => new MutationObserver((_, watch) => box.querySelector("button") && (watch.disconnect(), done())).observe(box, { childList: true }));
    const before = box.querySelector("button").disabled;
    document.getElementById("blind").click();
    await new Promise((done) => setTimeout(done, 3000));
    return [before, box.childElementCount];
  }, `${begin(BEER)}const report = await pw.report.calibration(model, cal, null);\nsave("a.html", report);`);
  check("an output that is cleared while the pictures are drawn stays empty", cleared, [true, 0]);
  await onScreen(page, "#blind");
  check("... and they are hidden", await page.isChecked("#blind"));
  await idle(page);
  await run(page, `const report = await pw.report.calibration(model, cal, test);\nsave(report.name, report);\ntold.count = report.figures.length;\ntold.drawn = report.figures.map(({ caption }) => caption);`);
  await offered(page, 1);
  const blind = await savedBy(page, 0);
  check("while the results are hidden the saved file has its pictures, none against the references of the test set", [/Held back: the test references were not used for this report\./.test(blind), (await openedAlone(blind)).captions.filter((caption) => /test set|and test$/.test(caption)), (blind.match(/<img /g) ?? []).length > 8], [true, [], true]);
  await context.close();
});

section("the reports of results with their pictures", async () => {
  const page = await go("?lv=2");
  const told = await run(page, `
const pick = cal.ids.map((_, i) => i);
const study = ["one", "two"].flatMap((Condition) => [10, 20, 30].flatMap((Reference, l) => ["A", "B"].flatMap((Lab, m) => [1, 2, 3].map((p) => ({ Condition, Reference, Result: Reference + 0.3 * m - 0.1 * p + 0.02 * l, Lab, Preparation: Condition + Reference + Lab + p })))));
const method = await pw.assessMethodPerformance(study, { units: "mg", scope: "intermediate", independentUnit: "Preparation", errorLimit: 0.6, projectedErrorLimit: 0.6, precisionLimit: 0.4, numSimulations: 40 });
const precision = await pw.assessSpectralPrecision(cal, { Material: pick.map(() => "m"), Condition: pick.map((i) => (i < 20 ? "static" : "moving")), Preparation: pick.map((i) => "p" + (i >> 2)) }, { numSimulations: 40, targetSD: 0.05 });
const [first, second] = [await pw.crossValidate(template, cal, { folds: 5 }), await pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), cal, { folds: 5 })];
const batches = pick.map((i) => "batch " + (i % 5));
const compared = await pw.pairedModelComparison(cal, first, second, { batches, bootstrapUnit: "batch", numBootstraps: 50, modelNames: ["SNV", "raw <spectra>"] });
const byModel = await pw.writeModelReport(model, cal, test, { crossValidation: first, includeValidationPlots: true });
const screen = await pw.screenPLS({ scatter: [null, pw.snv()] }, [1, 2, 3], cal, { folds: 5 });
const all = {
  method: await pw.writeMethodPerformanceReport(method),
  precision: await pw.writeSpectralPrecisionReport(precision, { includePlots: true }),
  comparison: await pw.writePairedModelReport(compared, { includePlots: true }),
  validation: await pw.writeValidationReport(first, cal, { groups: batches, batches, includePlots: true }),
  model: byModel,
  "six components": await pw.writeModelReport(await pw.pipeline(pw.snv(), pw.pls({ components: 6 })).fit(cal), cal, test),
  "validation of the model": byModel.validation,
  screening: await pw.report.calibration(model, cal, null, { search: screen, sections: ["selection"] }),
};
for (const [name, report] of Object.entries(all)) {
  save(name + ".html", report);
  told[name] = { captions: report.figures.map(({ caption }) => caption), says: report.figures.map(({ figure }) => figure.says), missing: report.notShown, tables: report.tables.filter((file) => report.files[file].length < 2e5).length };
}`);
  const names = Object.keys(told);
  const buttons = await offered(page, names.length);
  check("a button for each, none with a picture missing", buttons.map((text) => text.replace(/\(\d.*/, "(size)").concat(/missing|without/.test(text) ? " missing" : "")), names.map((name) => `Save ${name}.html (size)`));
  check("how many pictures each has", names.map((name) => [name, told[name].captions.length, told[name].missing]), [["method", 2, []], ["precision", 2, []], ["comparison", 2, []], ["validation", 2, []], ["model", 2, []], ["six components", 2, []], ["validation of the model", 2, []], ["screening", 1, []]]);
  for (const [k, name] of names.entries()) {
    const html = await savedBy(page, k);
    const { captions, says, tables } = told[name];
    check(`${name}: the file holds a PNG for every figure, its tables, and no way out of it`, [(html.match(/<img src="data:image\/png;base64,iVBORw0KGgo/g) ?? []).length - (html.match(/ class="pw-paper" /g) ?? []).length, /not in this copy|could not be drawn/.test(html), /(?:src|href)="(?!data:|#)/.test(html), (html.match(/href="data:text\/csv/g) ?? []).length >= tables], [captions.length, false, false, true]);
    for (const width of [768, 390]) {
      const { pictures, captions: seen, sideways, notes, onPaper, letters, seenThere, asked, said } = await openedAlone(html, { width });
      check(`... on paper its letters have 6.5 pt or more${width === 768 ? `; ${name === "six components" ? "six panels take two pictures there" : "one picture for each figure"}` : ""}`, [letters >= 6.5, seenThere], [true, captions.length + (name === "six components" ? 1 : 0)]);
      check(`... opened by itself at ${width} px: it asks for nothing, each picture stands over its caption with something on it, and nothing scrolls sideways`, [asked, said, seen, notes, pictures.map(({ alt }) => alt), pictures.every(({ corner, inks, shown, width: own }) => corner === "255,255,255,255" && inks > 8 && own >= 2 * shown), sideways, onPaper], [[], [], captions, [], captions.map((caption, i) => `${caption}. ${says[i]}`), true, 0, true]);
    }
  }
  await page.context().close();
});

section("a figure that is divided for paper", async () => {
  const page = await go("?lv=2");
  const made = await page.evaluate(async () => {
    const [pw, { withPictures }, { figurePNG }] = await Promise.all([import("./patworks.js"), import("./report-pictures.js"), import("./figure.js")]);
    await pw.load();
    const cal = (await pw.datasets.load("beer")).role("calibration");
    const figure = await pw.plots.innerRelation(await pw.pipeline(pw.snv(), pw.pls({ components: 6 })).fit(cal), cal, { components: [1, 2, 3, 4, 5, 6] });
    const report = (await pw.report.create("Divided")).addSection("One").addFigure(figure, { caption: "Narrow", width: 30 }).content();
    const { html } = await withPictures(report.html, report.figures);
    // What the pictures are to be: the lines of numbers and the note about them below the panels that they are about.
    const urlOf = async (part) => {
      const bytes = new Uint8Array(await (await figurePNG({ ...figure, ...part }, { width: 1000, theme: "light" })).arrayBuffer());
      return `data:image/png;base64,${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))}`;
    };
    const expected = [await urlOf({ panels: figure.panels.slice(0, 4), title: `${figure.title} (1 of 2)` }), await urlOf({ panels: figure.panels.slice(4), title: `${figure.title} (2 of 2)`, card: undefined, note: undefined })];
    const pictures = [...new DOMParser().parseFromString(html, "text/html").querySelectorAll(".pw-paper")].map((image) => image.getAttribute("src"));
    return { html, card: figure.card, note: figure.note, same: expected.map((url, k) => url === pictures[k]), count: pictures.length };
  });
  check("the figure has lines for LV1 to LV4, and a note about them", [made.card.map((line) => /LV ?\d/.exec(line)?.[0].replace(" ", "")), /Above are the lines of the first 4 of 6 components/.test(made.note)], [["LV1", "LV2", "LV3", "LV4"], true]);
  check("... which stand below the first of its two pictures, where these panels are, and not below the second", [made.count, made.same], [2, [true, true]]);
  const { letters, onPaper, pictures } = await openedAlone(made.html, { width: 1024 });
  check("one that may take 30 % of the page takes on paper the width that its pictures there are made for; on screen it stays narrow", [letters >= 6.5, onPaper, pictures[0].shown < 400], [true, true, true]);
  await page.context().close();
});

section("the tables of the precision and the comparison report on paper", async () => {
  const page = await go("?lv=2");
  const reports = await page.evaluate(async () => {
    const pw = await import("./patworks.js");
    await pw.load();
    const all = {};
    const ids = Array.from({ length: 64 }, (_, i) => `s${i}`);
    const wave = (k) => Math.sin(1.7 * k + 0.3 * Math.sin(k));
    // Usual numbers and names; and small numbers, long words, and names that have no place to break.
    for (const [how, size, conditions, names, models] of [
      ["usual", 1, ["static", "moving belt at 0.5 m/s", "free fall", "probe"], ["Extract", "Water"], ["SNV", "Savitzky-Golay second derivative, PLS with 12 components"]],
      ["hard", 1 / 3000, ["Polypropylene", "moving belt at 0.5 m/s", "probe_with_a_long_unbroken_identifier_number_7", "Homogenised_M"], ["Crystallinity", "MOISTURE_WWWW"], ["raw_spectra_support_vector_regression_radial_basis", "B"]],
    ]) {
      const X = Float64Array.from({ length: 64 * 3 }, (_, k) => size * (1 + 0.1 * wave(k) + 0.03 * wave(7 * k)));
      const study = { Material: ids.map((_, i) => `m${i % 2}`), Condition: ids.map((_, i) => conditions[i % 4]), Preparation: ids.map((_, i) => `p${i >> 3}`), Laboratory: ids.map((_, i) => `L${i >> 5}`) };
      const precision = await pw.assessSpectralPrecision({ X, rows: 64, cols: 3 }, study, { numSimulations: 20, targetSD: 0.05 * size, model: [[1, 0], [0, 1], [0, 0]], responseNames: names });
      const Y = Float64Array.from({ length: 128 }, (_, k) => size * (10 + (k % 7)));
      const data = new pw.Dataset({ ids, axis: [1, 2, 3], X, Y, responseNames: names });
      const guess = (error) => ({ ids, responseNames: names, values: Y.map((v, k) => v + size * error * (wave(k + error) - 0.3)) });
      const compared = await pw.pairedModelComparison(data, guess(0.12), guess(0.05), { responseNames: names, batches: ids.map((_, i) => `b${i % 5}`), bootstrapUnit: "batch", numBootstraps: 50, modelNames: models });
      all[`precision, ${how}`] = pw.writeSpectralPrecisionReport(precision).html;
      all[`comparison, ${how}`] = pw.writePairedModelReport(compared).html;
    }
    return all;
  });
  await page.context().close();
  const context = await browser.newContext();
  const paper = await context.newPage();
  /** What of the tables is not whole at this width of the page: a table or a cell that sticks out, a number in two lines, a row of more than a quarter of the page. */
  const faults = () => paper.evaluate(() => {
    const [right, tall] = [document.body.getBoundingClientRect().right, innerHeight / 4];
    const lines = (cell) => { const range = document.createRange(); range.selectNodeContents(cell); return new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size; };
    return [...document.querySelectorAll("table")].flatMap((table) => {
      const name = table.parentElement.previousElementSibling.textContent.slice(0, 40);
      const cells = [...table.querySelectorAll("th,td")];
      return [
        ...(table.getBoundingClientRect().right > right + 1 ? [`${name}: wider than the page`] : []),
        ...(cells.some((cell) => cell.scrollWidth > cell.clientWidth + 1) ? [`${name}: a cell is cut`] : []),
        ...(cells.some((cell) => /^[-\u2212]?\d[\d.]*(?:e-?\d+)?$/.test(cell.textContent) && lines(cell) > 1) ? [`${name}: a number in two lines`] : []),
        ...([...table.rows].some((row) => row.getBoundingClientRect().height > tall) ? [`${name}: a tall row`] : []),
      ];
    });
  });
  for (const [name, html] of Object.entries(reports)) {
    await paper.setContent(html);
    await paper.emulateMedia({ media: "print" });
    for (const [size, width, height] of [["Letter", 279.4, 215.9], ["A4", 297, 210]]) {
      for (const [way, wide, high] of [["across", width, height], ["upright", height, width]]) {
        // (Less the 12 mm around it, in px.)
        await paper.setViewportSize({ width: Math.floor(((wide - 24) / 25.4) * 96), height: Math.floor(((high - 24) / 25.4) * 96) });
        check(`${name}, on ${size} ${way}: every table is whole, no number is in two lines, no row is tall`, await faults(), []);
      }
    }
    await paper.emulateMedia({ media: "screen" });
    const looks = () => paper.evaluate(() => [...document.querySelectorAll("body *:not(wbr)")].flatMap((node) => { const { x, y, width, height } = node.getBoundingClientRect(); return [x, y, width, height]; }));
    const onScreenNow = [];
    for (const width of [390, 1024]) await paper.setViewportSize({ width, height: 768 }), onScreenNow.push(...(await looks()));
    await paper.setContent(html.replace(/^wbr\{[^]*?(?=<\/style>)/m, "").replaceAll("<wbr>", browserName === "webkit" ? "<wbr hidden>" : "")); // (WebKit moves no letters together over a place where the text is cut, even one that takes no room: 0.8 px in FirstScans|MeetingTarget)
    const before = [];
    for (const width of [390, 1024]) await paper.setViewportSize({ width, height: 768 }), before.push(...(await looks()));
    check(`${name}: on screen the rules for paper change nothing`, [before.length === onScreenNow.length, html.includes("@media print"), Math.max(...before.map((v, k) => Math.abs(v - onScreenNow[k]))) < 0.5], [true, true, true]);
  }
  await context.close();
});

section("what is given in place of a report", async () => {
  const page = await go("?lv=4");
  const refusals = await run(page, `const line = await pw.plots.spectra(cal);
for (const [name, give] of Object.entries({ promise: () => pw.report.calibration(model, cal, null), dataset: () => cal, builder: () => builder })) try { save("a.html", give()); told[name] = "kept"; } catch (error) { told[name] = error.message; }
const builder = await pw.report.create("a");
try { save("a.html", builder); } catch (error) { told.builder = error.message; }
const wide = new pw.Dataset({ ids: Array.from({ length: 400 }, (_, i) => "s" + i), axis: Array.from({ length: 6000 }, (_, j) => j + 1), X: new Float64Array(400 * 6000).fill(1) });
const large = await pw.plots.spectra(wide, { maxLines: 400 });
const big = (await pw.report.create("Big")).addSection("One");
for (let k = 0; k < 8; k++) big.addFigure(large);
big.addFigure(line);
save("big.html", big.content());
plot(large);`);
  // (What a saved report holds counts for a figure that is plotted after it too.)
  check("a large figure that is plotted after such a report is not shown, and why", [await page.$$eval("#script-output .figure", (list) => list.length), await page.$$eval("#script-output pre.warn", (list) => list.map((pre) => /is not shown: the figures of a run hold at most 120 MB/.test(pre.textContent)))], [0, [true]]);
  check("a promise, a dataset and a builder are refused, with what to do", [/write await/.test(refusals.promise), /takes text.*or a report that pw\.report makes/.test(refusals.dataset), /takes text/.test(refusals.builder)], [true, true, true]);
  const [button] = await offered(page, 1);
  const html = await savedBy(page, 0);
  check("figures that hold more numbers than the page can take: the first of them, and the small one after them", [/pictures missing\)$/.test(button), (html.match(/<img /g) ?? []).length + (html.match(/could not be drawn: the figures of a run hold at most 120 MB of numbers together/g) ?? []).length, /figure-9" style="max-width:100%">\n<img/.test(html)], [true, 9, true]);
  await page.context().close();

  // (Its error is one of the network, as of a device that is offline.)
  const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: "block", viewport: { width: 1024, height: 768 } });
  const cut = await context.newPage();
  await cut.route("**/report-pictures.js", (route) => route.abort());
  await cut.goto(origin);
  await cut.waitForFunction(() => globalThis.patworksPage?.engine().drawn > 0, null, { timeout: 60000 });
  await run(cut, `save("a.html", await pw.report.calibration(model, cal, null, { sections: ["data"] }));`);
  const [only] = await offered(cut, 1);
  check("where what draws them does not load, the report is offered without its pictures, which it, its button and the output say", [/^Save a\.html \(\d+ kB, without its pictures\)$/.test(only), /The picture is not in this copy of the report/.test(await savedBy(cut, 0)), await cut.$$eval("#script-output pre.warn", (list) => list.map((pre) => pre.textContent.replace(/\(.*/, "")))], [true, true, ["The pictures of a.html are not in it: what draws them did not load; is the device offline? "]]);
  await context.close();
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
