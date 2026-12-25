#!/usr/bin/env node
// Files with several columns beside the spectra, in a browser: the page asks
// what the columns are (web/columns-card.js), and reads the file so.
//   - the list: what it proposes, what it refuses with its reason, its size
//     for a finger, in one page and in stages, upright and not;
//   - the study: the numbers of the same file without the other columns; the
//     code that reads it so runs; the same for instrument files with a table;
//   - the same file with another column of reference values is another study,
//     with a log of its own; the studies of before keep theirs;
//   - test results of a hidden test set stay hidden however the columns are
//     chosen: a value of theirs is looked for in all that the page shows,
//     stores, saves and writes;
//   - saved files: they say what was chosen, open with those columns only,
//     and an earlier page refuses them;
//   - without the network the list is there; where it cannot load, the page
//     says so and changes nothing.
//
//   NODE_PATH=$(npm root -g) node tools/check_columns_page.mjs [--browser=webkit] [--view=stages] [--only=<words of a section>]
//
// Exits non-zero on any failure.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { browserName, launchBrowser, servePage } from "./page_browser.mjs";
import { synthetic } from "./page_fixtures.mjs";
import { inStages } from "./page_stages.mjs";
import { applySplitCard, chooseColumns, idle } from "./saved_analyses.mjs";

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

const newContext = (options = {}) => browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true, acceptDownloads: true, serviceWorkers: "block", ...options });
const go = async (context, at = origin) => {
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && !/ERR_|Failed to load/.test(message.text()) && errors.push(message.text()));
  await page.goto(`${at}/`);
  await page.waitForFunction(() => globalThis.patworksPage?.engine().worker && globalThis.patworksPage.engine().drawn > 0, null, { timeout: 60000 });
  await idle(page);
  return page;
};
const status = (page) => page.textContent("#file-status");
const settled = async (page) => {
  await page.waitForFunction(() => /^Opened|not opened|Nothing changed/.test(document.getElementById("file-status").textContent) && !document.body.dataset.busy, null, { timeout: 60000 });
  await idle(page);
  return status(page);
};
const asCsv = (content, name) => ({ name, mimeType: "text/csv", buffer: Buffer.from(content) });
/** Open files; `uses`: the answer about their columns (none: no question). What the page then says. */
const open = async (page, files, uses) => {
  await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await page.setInputFiles("#spectra-open", files);
  if (uses !== undefined) await chooseColumns(page, uses);
  return settled(page);
};
/** Press Open of the list on screen, which closes it; what the page then says. */
const proceed = async (page) => {
  await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await page.click("#columns-open");
  return settled(page);
};
/** "Columns…" of the study on screen. */
const again = async (page, uses) => {
  await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await page.click("#columns-change");
  await chooseColumns(page, uses);
  return settled(page);
};
const save = async (page) => {
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#analysis-save")]);
  return readFileSync(await download.path(), "utf8");
};
const openAnalysis = async (page, saved, name) => {
  await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await page.setInputFiles("#analysis-open", { name, mimeType: "application/json", buffer: Buffer.from(typeof saved === "string" ? saved : JSON.stringify(saved)) });
  await page.waitForFunction((file) => document.getElementById("file-status").textContent.includes(file) && !document.body.dataset.busy, name, { timeout: 60000 });
  await idle(page);
  return status(page);
};
const runCode = async (page) => {
  await page.evaluate(() => (document.getElementById("code-panel").open = true));
  await page.click("#code-run");
  await page.waitForFunction(() => /results|rror|ailed|iffer/.test(document.getElementById("code-status").textContent), null, { timeout: 60000 });
  return page.textContent("#code-status");
};
const click = async (page, id) => {
  await page.evaluate((name) => document.getElementById(name).click(), id);
  await idle(page);
};
/** The list on screen: every column with its proposed use, the uses it can have, and what is said of it. */
const list = (page) =>
  page.evaluate(() => ({
    lines: Object.fromEntries([...document.querySelectorAll(".columns-line")].map((line) => {
      const select = line.querySelector("select");
      return [select.dataset.column, { use: select.value, uses: [...select.options].map((option) => option.value), about: line.querySelector(".hint").textContent }];
    })),
    said: document.getElementById("columns-said").textContent,
    open: !document.getElementById("columns-open").disabled,
  }));
const uses = (shown) => Object.fromEntries(Object.entries(shown.lines).map(([header, { use }]) => [header, use]));
/** The study on screen: its key, its numbers, and whether its test results are hidden. */
const study = (page) =>
  page.evaluate(() => {
    const state = globalThis.patworksPage.state();
    return { key: globalThis.patworksPage.split().key, rmsecv: document.getElementById("tile-rmsecv").textContent, rmsep: document.getElementById("tile-rmsep").textContent, hidden: state.blind && !state.revealed, log: state.exposures.map((entry) => entry.how) };
  });
const recordsOf = (page, file) => page.evaluate((key) => Object.keys(localStorage).filter((name) => name.includes(key) && name.endsWith(":logs:v4")).map((name) => name.split(":")[1]).sort(), file);
const everything = (page) => page.evaluate(() => JSON.stringify([globalThis.patworksPage.state(), globalThis.patworksPage.numbers(), Object.entries(localStorage).sort()]));
const keyOf = (text) => `csv-${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
const readKey = (file, response, classes = null) => `${file}~read-${createHash("sha256").update(JSON.stringify([response, classes])).digest("hex").slice(0, 16)}`;

// ---------------------------------------------------------------- the files
const AXIS = Array.from({ length: 40 }, (_, k) => 1100 + 10 * k);
const { y, rows } = synthetic({ count: 32, axis: AXIS, seed: 20261225 });
const test = (i) => i % 4 === 3;
/** 24 calibration and 8 test spectra of 40 points, made up, with these columns ({ header: (row) => entry }). */
const file = (columns) => [["id", "role", ...Object.keys(columns), ...AXIS], ...rows.map((row, i) => [`M${i + 1}`, test(i) ? "test" : "calibration", ...Object.values(columns).map((entry) => entry(i)), ...row.map((v) => v.toFixed(5))])].map((line) => line.join(",")).join("\n");
const moisture = (i) => y[i];
// The test results that must not be seen: every one can be told from all other numbers of the page.
const MARK = "987.6";
const protein = (i) => (test(i) ? `${MARK}${10 + i}` : (20 - y[i] / 2 + (i % 3) / 10).toFixed(2));
const site = (i) => ["Aarhus", "Odense", "Vejle"][i % 3];
const COLUMNS = {
  "Moisture (%)": moisture,
  "Protein (%)": protein,
  Operator: (i) => ["Bo", "Ida"][Math.floor(i / 4) % 2],
  Time: (i) => `2026-01-${String(1 + (i % 28)).padStart(2, "0")} 08:30`,
  "Temperature (°C)": (i) => 20 + (i % 5),
  Remark: () => "",
};
const WIDE = file(COLUMNS);
const FILE = keyOf(WIDE);
const CHOICE = { "Moisture (%)": "reference", "Protein (%)": "other", Operator: "batches", Time: "sample", "Temperature (°C)": "sample", Remark: "out" };

// ---------------------------------------------------------------- the list
section("the list of the columns", async () => {
  for (const [width, height] of [[1024, 768], [768, 1024]]) {
    const context = await newContext({ viewport: { width, height } });
    const page = await go(context);
    const before = await everything(page);
    await page.setInputFiles("#spectra-open", asCsv(WIDE, "wide.csv"));
    await page.waitForSelector("#columns-dialog[open]");
    const shown = await list(page);
    check(`${width}x${height}: what it proposes; of two columns of numbers it takes none as the reference`, uses(shown), { "Moisture (%)": "other", "Protein (%)": "other", Operator: "sample", Time: "sample", "Temperature (°C)": "sample", Remark: "out" });
    check("... so the file cannot be opened yet, and why", [shown.open, shown.said], [false, "Choose which column holds the reference values."]);
    check("... the kinds, with examples of the calibration rows", ["Protein (%)", "Operator", "Time", "Remark"].map((name) => shown.lines[name].about), [`numbers: ${[0, 1, 2].map(protein).join(", ")}`, "text: Bo, Ida", "times: 2026-01-01 08:30, 2026-01-02 08:30, 2026-01-03 08:30", "no entries"]);
    check("... and no test result", (await page.textContent("#columns-dialog")).includes(MARK), false);
    check("... text cannot be the reference values", shown.lines.Operator.uses, ["batches", "classes", "sample", "out"]);
    const places = () => page.evaluate(() => {
      const box = (element) => (({ top, bottom, left, right, width: w, height: h }) => ({ top, bottom, left, right, w, h }))(element.getBoundingClientRect());
      const dialog = box(document.getElementById("columns-dialog"));
      const selects = [...document.querySelectorAll("#columns-dialog select, #columns-dialog button")].map(box);
      const inside = [...document.querySelectorAll("#columns-dialog > :not(style)")].map(box);
      const { scrollWidth, clientWidth } = document.getElementById("columns-lines");
      return {
        fits: dialog.top >= 0 && dialog.left >= 0 && dialog.right <= innerWidth && dialog.bottom <= innerHeight && scrollWidth <= clientWidth,
        inside: inside.every(({ top, bottom }) => top >= dialog.top && bottom <= dialog.bottom),
        tall: selects.every(({ h }) => h >= 44),
        buttons: box(document.getElementById("columns-open")).top,
      };
    });
    const first = await places();
    check("... it fits the window, every list and button is 44 px high", [first.fits, first.inside, first.tall], [true, true, true]);
    // A choice moves nothing, and one use is of one column.
    await page.selectOption('[data-column="Moisture (%)"]', "reference");
    check("one is chosen: it can be opened", [(await list(page)).open, (await list(page)).said], [true, ""]);
    check("... and the buttons stand where they stood", (await places()).buttons, first.buttons);
    await page.selectOption('[data-column="Protein (%)"]', "reference");
    await page.selectOption('[data-column="Operator"]', "batches");
    await page.selectOption('[data-column="Temperature (°C)"]', "batches");
    check("chosen for a second column, a use leaves the first", uses(await list(page)), { "Moisture (%)": "other", "Protein (%)": "reference", Operator: "sample", Time: "sample", "Temperature (°C)": "batches", Remark: "out" });
    await page.tap("#columns-cancel");
    check("Cancel: nothing changes, and the page says so", [await settled(page), (await everything(page)) === before, await page.$("#columns-dialog")], ["wide.csv was not opened: no columns were chosen. Nothing changed.", true, null]);
    // Many columns: the lines scroll, the buttons do not.
    const many = file({ ...Object.fromEntries(Array.from({ length: 58 }, (_, k) => [`Note ${k} with a long header that takes its room`, () => `n${k}`])), "Moisture (%)": moisture, "Protein (%)": protein });
    await page.setInputFiles("#spectra-open", asCsv(many, "many.csv"));
    await page.waitForSelector("#columns-dialog[open]");
    const long = await places();
    check("60 columns: the lines scroll in it", [long.fits, long.inside, await page.evaluate(() => document.getElementById("columns-lines").scrollHeight > document.getElementById("columns-lines").clientHeight)], [true, true, true]);
    await page.keyboard.press("Escape");
    check("... Escape closes it", await settled(page), "many.csv was not opened: no columns were chosen. Nothing changed.");
    check("61: refused as before there was the list", /^many\.csv was not opened\. AMBIGUOUS_RESPONSE: Several columns could be the response/.test(await open(page, asCsv(many.replace("Moisture (%)", "Fat (%),Moisture (%)").split("\n").map((line, i) => (i ? line.replace(/^([^,]*,[^,]*)/, "$1,1.5") : line)).join("\n"), "many.csv"))));
    await context.close();
  }
});

section("what it proposes and refuses", async () => {
  const context = await newContext();
  const page = await go(context);
  const proposed = async (columns, name = "columns.csv") => {
    await page.setInputFiles("#spectra-open", asCsv(file(columns), name));
    await page.waitForSelector("#columns-dialog[open]");
    const shown = await list(page);
    await page.click("#columns-cancel");
    await settled(page);
    return shown;
  };
  check("the only column of numbers is the reference; text, times and what the header explains are not", uses(await proposed({ Site: site, "Drying time (min)": (i) => 10 + (i % 7), Moisture: moisture, Nr: (i) => i + 1 })), { Site: "sample", "Drying time (min)": "sample", Moisture: "reference", Nr: "sample" });
  check("the first of several batch columns, and of several class columns", uses(await proposed({ run: site, Batch: site, Class: site, label: site, Moisture: moisture })), { run: "batches", Batch: "sample", Class: "classes", label: "sample", Moisture: "reference" });
  check("... one with a gap is no proposal", uses(await proposed({ run: (i) => (i === 5 ? "" : site(i)), Batch: site, Moisture: moisture })), { run: "sample", Batch: "batches", Moisture: "reference" });
  check("numbers headed like batches", uses(await proposed({ BatchID: (i) => 100 + (i % 6), Moisture: moisture })), { BatchID: "batches", Moisture: "reference" });
  const twice = await proposed({ Moisture: moisture, "Fat (%)": protein, "Fat (%) ": protein });
  check("two columns of one name can only be left out, and it says why", [twice.lines["Fat (%)"].uses, twice.lines["Fat (%)"].about.endsWith(". Two columns have this name: give them different names in the file to use them.")], [["out"], true]);

  await page.setInputFiles("#spectra-open", asCsv(file({ "Moisture (%)": (i) => (i === 6 ? "NA" : y[i]), "Fat (%)": moisture, Operator: (i) => ([2, 8, 19].includes(i) ? "" : site(i)) }), "gaps.csv"));
  await page.waitForSelector("#columns-dialog[open]");
  await page.selectOption('[data-column="Operator"]', "batches");
  check("batches with missing entries: which samples", [(await list(page)).open, (await list(page)).said], [false, "3 samples have no Operator (M3, M9, M20); every sample needs a batch."]);
  await page.selectOption('[data-column="Operator"]', "classes");
  await page.selectOption('[data-column="Moisture (%)"]', "reference");
  await page.click("#columns-open");
  await page.waitForFunction(() => /reference value/.test(document.getElementById("columns-said").textContent));
  check("a reference with a missing value: said in the list, which stays", [(await list(page)).said, uses(await list(page))["Moisture (%)"]], ["1 row has no reference value (M7). The page cannot use it yet.", "reference"]);
  await page.selectOption('[data-column="Fat (%)"]', "reference");
  await page.selectOption('[data-column="Operator"]', "sample");
  check("... another column then opens", /^Opened gaps\.csv: 32 spectra of 40 points/.test(await proceed(page)) || (await status(page)));
  check("the page says what the columns are used for", /\. "Fat \(%\)" holds the reference values; sample information: "Operator"; other reference values, kept and not used yet: "Moisture \(%\)"\. /.test(await status(page)) || (await status(page)));
  check("a fault of the file is no question about columns", await open(page, asCsv(WIDE.replace("\nM3,", "\nM2,"), "twice.csv"), CHOICE), 'twice.csv was not opened. DUPLICATE_ID: The id "M2" appears on line 3 and line 4.');
  check("a file whose columns are clear is not asked about, and has no list with one column", [/^Opened plain\.csv/.test(await open(page, asCsv(file({ "Moisture (%)": moisture }), "plain.csv"))), await page.isVisible("#columns-change")], [true, false]);
  await context.close();
});

// ---------------------------------------------------------------- the study
section("the study, its code and its saved file", async () => {
  const context = await newContext();
  const page = await go(context);
  await open(page, asCsv(file({ "Moisture (%)": moisture, batch: COLUMNS.Operator }), "narrow.csv"));
  const narrow = await study(page);
  const said = await open(page, asCsv(WIDE, "wide.csv"), CHOICE);
  const wide = await study(page);
  check("opened, with what the columns are used for", said.includes('"Moisture (%)" holds the reference values; "Operator" the batches; sample information: "Time" and "Temperature (°C)"; other reference values, kept and not used yet: "Protein (%)"; left out: "Remark".') || said);
  check("the numbers of the file without the other columns", [wide.rmsecv, wide.rmsep], [narrow.rmsecv, narrow.rmsep]);
  check("a study of its own", wide.key, readKey(FILE, "Moisture (%)"));
  check("the code says so, and gives the same results", [(await page.textContent("#code")).includes('pw.datasets.fromCSV(files["wide.csv"], { group: "Operator", response: "Moisture (%)", samples: ["Time", "Temperature (°C)"] })'), /^Same results/.test(await runCode(page))], [true, true]);
  const saved = JSON.parse(await save(page));
  check("the saved file: what was chosen", [saved.version, saved.requires, saved.read, saved.batches.readOptions], [4, ["batches", "column-choice"], { response: "Moisture (%)", group: "Operator", classes: null, samples: ["Time", "Temperature (°C)"], other: ["Protein (%)"], leftOut: ["Remark"] }, { group: "Operator" }]);
  check("... it opens again", /all \d+ saved predictions match/.test(await openAnalysis(page, saved, "moisture.json")) || (await status(page)));

  // Columns…: the choice of now; the same one changes nothing.
  const before = await everything(page);
  await page.click("#columns-change");
  await page.waitForSelector("#columns-dialog[open]");
  check("Columns…: the choice on screen", uses(await list(page)), CHOICE);
  check("... taken again: nothing changes", [await proceed(page), (await everything(page)) === before], ["wide.csv: the columns are used as before. Nothing changed.", true]);
  check("... cancelled: nothing changes", [await again(page, null), (await everything(page)) === before], ["wide.csv: the columns are used as before. Nothing changed.", true]);

  // Other uses of the columns beside the reference: the same study.
  await page.evaluate(() => ((document.getElementById("exclude-id").value = "M1"), document.getElementById("exclude-id-button").click()));
  await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length === 1);
  await idle(page);
  await again(page, { Operator: "sample", "Temperature (°C)": "out" });
  check("other batches and sample information: the same study with its log", [(await study(page)).key, await page.evaluate(() => globalThis.patworksPage.state().curationLog.length)], [wide.key, 1]);
  // Another reference: another study.
  await again(page, { "Protein (%)": "reference" });
  const other = await study(page);
  check("another reference: another study, with a log of its own", [other.key, await page.evaluate(() => globalThis.patworksPage.state().curationLog.length), other.rmsecv === wide.rmsecv], [readKey(FILE, "Protein (%)"), 0, false]);
  check("... whose record says which", await page.evaluate((key) => JSON.parse(localStorage.getItem(`patworks-online:${key}:logs:v4`)).name, other.key), 'wide.csv with "Protein (%)" as the reference values');
  const there = inStages ? "Columns… in stage 1 Data" : "Columns…";
  const wanted = `was saved with "Moisture (%)" as the reference values, and this page reads "Protein (%)". Choose it under ${there}, then open the file again. Nothing changed.`;
  const kept = await everything(page);
  check("a file saved with the other column is refused, and says what to do", [await openAnalysis(page, saved, "moisture.json"), (await everything(page)) === kept], [`moisture.json ${wanted}`, true]);
  check("... also one without the choice", /^old\.json was saved with the columns that the page takes without a choice, and this page reads "Protein \(%\)" as the reference values\. /.test(await openAnalysis(page, { ...saved, requires: ["batches"], read: undefined, batches: { ...saved.batches, readOptions: null } }, "old.json")) || (await status(page)));
  check("... a list without the choice, a choice that is not listed, and one of another form", [await openAnalysis(page, { ...saved, read: undefined }, "a.json"), await openAnalysis(page, { ...saved, requires: ["batches"] }, "b.json"), await openAnalysis(page, { ...saved, read: { response: "x" } }, "c.json")], ["a.json was not opened: it requires a choice of columns and does not say which. Nothing changed.", "b.json was not opened: it carries a choice of columns but does not list it among what it requires. Nothing changed.", "c.json was not opened: what it says of its columns is not in a form this page reads. Nothing changed."]);
  await again(page, { "Moisture (%)": "reference", Operator: "batches" });
  check("chosen under Columns…: its log is back, and the file opens", [await page.evaluate(() => globalThis.patworksPage.state().curationLog.length), /all \d+ saved predictions match/.test(await openAnalysis(page, saved, "moisture.json")) || (await status(page))], [1, true]);
  // Classes alone.
  await again(page, { "Moisture (%)": "out", "Protein (%)": "out", Operator: "classes" });
  check("classes and no reference values: a classifier", [(await study(page)).key, await page.evaluate(() => globalThis.patworksPage.state().model), (await page.textContent("#code")).includes('{ classes: "Operator", ')], [readKey(FILE, null, "Operator"), "plsda", true]);
  const sorted = JSON.parse(await save(page));
  check("... its file opens again, and that of the regression does not", [/match/.test(await openAnalysis(page, sorted, "classes.json")) || (await status(page)), await openAnalysis(page, saved, "moisture.json")], [true, `moisture.json was saved with "Moisture (%)" as the reference values, and this page reads none. Choose it under ${there}, then open the file again. Nothing changed.`]);
  await click(page, "study-beer");
  check("beer has no list of columns", await page.isVisible("#columns-change"), false);

  // The page before the list: it refuses the file, and leaves the logs of these studies alone.
  const old = await servePage({ commit: "74a2950751894d9f5e4351f5164b42d9202838b2" });
  const earlier = await go(context, old.origin);
  check("the page of before says that it needs a newer one", /needs a newer version of this page: it uses column-choice\./.test(await openAnalysis(earlier, saved, "moisture.json")) || (await status(earlier)));
  old.close();
  await context.close();
});

section("studies from before the list", async () => {
  const context = await newContext();
  const page = await go(context);
  // (a) One column only can be the reference: whatever the others are, the file's own key.
  const one = file({ Operator: site, Moisture: moisture, Time: COLUMNS.Time });
  const keys = [];
  for (const given of [{ Operator: "batches" }, { Operator: "sample" }, { Operator: "out", Time: "out" }]) {
    await open(page, asCsv(one, "one.csv"), given);
    keys.push((await study(page)).key);
  }
  check("one column of numbers: the file's own key, whatever the others are", keys, Array(3).fill(keyOf(one)));
  await again(page, { Operator: "classes" });
  check("... but with other classes a study of its own", (await study(page)).key, readKey(keyOf(one), "Moisture", "Operator"));
  // (b) Two columns of numbers: the answer that the page asked for before.
  const two = file({ Day: (i) => 1 + (i % 4), Moisture: moisture });
  await open(page, asCsv(two, "two.csv"), { Day: "batches", Moisture: "reference" });
  check("only the batches chosen: the file's own key", [(await study(page)).key, (await page.textContent("#code")).includes('fromCSV(files["two.csv"], { group: "Day" })')], [keyOf(two), true]);
  const saved = JSON.parse(await save(page));
  check("... and a saved file as before", [saved.requires, saved.read, saved.batches.readOptions], [["batches"], undefined, { group: "Day" }]);
  await again(page, { Day: "sample" });
  check("... the day as sample information: the same study", (await study(page)).key, keyOf(two));
  await again(page, { Moisture: "batches", Day: "reference" });
  check("the two the other way round: another study", (await study(page)).key, readKey(keyOf(two), "Day"));
  check("... where a file from before is refused by the names of its columns", await openAnalysis(page, saved, "day.json"), `day.json was saved with "Moisture" as the reference values, and this page reads "Day". Choose it under ${inStages ? "Columns… in stage 1 Data" : "Columns…"}, then open the file again. Nothing changed.`);
  await context.close();

  // Only a record of before: what is chosen first is its study.
  const bare = await newContext();
  const tab = await go(bare);
  await tab.evaluate((key) => localStorage.setItem(`patworks-online:${key}:logs:v4`, JSON.stringify({ v: 4, schema: 5, name: "two.csv", generation: 0, version: 1, resetAt: null, audit: true, blind: true, revealed: false, blindGen: 1, exposures: [], curation: [] })), keyOf(two));
  await tab.setInputFiles("#spectra-open", asCsv(two, "two.csv"));
  await tab.waitForSelector("#columns-dialog[open]");
  const shown = await list(tab);
  check("a hidden study of before does not say its columns: numbers that repeat may be its batches, none is sample information, and none is shown", ["Day", "Moisture"].map((name) => [shown.lines[name].uses, shown.lines[name].about.startsWith("numbers: hidden (blind). ")]), [[["reference", "batches", "other", "out"], true], [["reference", "other", "out"], true]]);
  await tab.selectOption('[data-column="Moisture"]', "reference");
  await tab.selectOption('[data-column="Day"]', "batches");
  await proceed(tab);
  check("... it opens as it was, hidden", await study(tab).then(({ key, hidden, rmsep }) => [key, hidden, /\d/.test(rmsep)]), [keyOf(two), true, false]);
  await bare.close();
});

// ---------------------------------------------------------------- hidden test results
section("hidden test results stay hidden", async () => {
  const context = await newContext();
  const page = await go(context);
  await open(page, asCsv(WIDE, "wide.csv"), CHOICE);
  await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await page.check("#blind");
  await idle(page);
  check("hidden with Moisture", (await study(page)).hidden);
  /** Where a test result of Protein is found: in the page (also what is not on screen), in storage, in the code, the script, a saved file. */
  const found = async () => {
    const places = await page.evaluate((mark) => {
      const text = [document.documentElement.outerHTML, ...[...document.querySelectorAll("input, textarea, select")].map((field) => field.value)].join("\n");
      return [text.includes(mark) ? "page" : "", JSON.stringify(Object.entries(localStorage)).includes(mark) ? "storage" : "", JSON.stringify(Object.entries(sessionStorage)).includes(mark) ? "session" : ""].filter(Boolean);
    }, MARK);
    if ((await save(page)).includes(MARK)) places.push("saved file");
    return places;
  };
  check("no test result of the other column anywhere", await found(), []);
  await page.click("#columns-change");
  await page.waitForSelector("#columns-dialog[open]");
  const shown = await list(page);
  const BARRED = "It holds test results that are hidden: it can be batches or sample information again once they are shown.";
  check("the list shows no number, and neither column can be made one that is shown", ["Moisture (%)", "Protein (%)", "Temperature (°C)"].map((name) => [shown.lines[name].uses.length, shown.lines[name].about]), [[3, `numbers: hidden (blind). ${BARRED}`], [3, `numbers: hidden (blind). ${BARRED}`], [6, "numbers: hidden (blind)"]]);
  check("... no value is in it", (await page.textContent("#columns-dialog")).includes(MARK), false);
  await page.selectOption('[data-column="Protein (%)"]', "reference");
  await proceed(page);
  const other = await study(page);
  check("the same file with Protein opens hidden, and its log says so", [other.key, other.hidden, /\d/.test(other.rmsep), other.log], [readKey(FILE, "Protein (%)"), true, false, ["opened with its test results hidden, as they are with other columns of the file"]]);
  check("... its test results are nowhere", await found(), []);
  check("... nor in its files, tables and code", (await page.evaluate(() => [...document.querySelectorAll("table, pre, svg, [title], [aria-label]")].map((node) => node.outerHTML).join())).includes(MARK), false);
  // Also as classes, and also when the file is picked again.
  await open(page, asCsv(WIDE, "wide.csv"), { "Protein (%)": "out", "Moisture (%)": "reference", Operator: "classes" });
  check("with other classes, picked again: hidden", await study(page).then(({ key, hidden }) => [key, hidden]), [readKey(FILE, "Moisture (%)", "Operator"), true]);
  await page.click("#columns-change");
  await page.waitForSelector("#columns-dialog[open]");
  check("... a column left out meanwhile is still kept from being shown, and so are the classes of a hidden study", [(await list(page)).lines["Protein (%)"].uses, (await list(page)).lines.Operator.uses], [["reference", "other", "out"], ["classes", "out"]]);
  await page.click("#columns-cancel");
  await settled(page);
  await again(page, { Operator: "out", "Protein (%)": "reference" });
  await click(page, "reveal");
  const locked = await study(page);
  check("locked with Protein: its results are shown", [locked.key, locked.hidden, /\d/.test(locked.rmsep)], [readKey(FILE, "Protein (%)"), false, true]);
  await again(page, { "Moisture (%)": "reference", "Protein (%)": "other" });
  check("... and those with Moisture stay hidden", await study(page).then(({ key, hidden, rmsep }) => [key, hidden, /\d/.test(rmsep)]), [readKey(FILE, "Moisture (%)"), true, false]);
  check("... after a reload too", await (async () => {
    await page.reload();
    await idle(page);
    await open(page, asCsv(WIDE, "wide.csv"), { ...CHOICE, Operator: "out" });
    const now = await study(page);
    return [now.key, now.hidden, /\d/.test(now.rmsep)];
  })(), [readKey(FILE, "Moisture (%)"), true, false]);
  check("each choice of columns has its record", await recordsOf(page, FILE), [readKey(FILE, "Moisture (%)"), readKey(FILE, "Moisture (%)", "Operator"), readKey(FILE, "Protein (%)")].sort());
  await context.close();

  // Left out when the test set was hidden: it can hold results all the same.
  const left = await newContext();
  const third = await go(left);
  await open(third, asCsv(WIDE, "wide.csv"), { ...CHOICE, "Protein (%)": "out", "Temperature (°C)": "out" });
  await third.check("#blind");
  await idle(third);
  await third.click("#columns-change");
  await third.waitForSelector("#columns-dialog[open]");
  check("numbers left out before the test set was hidden: not to be shown either, unless their header explains them", [(await list(third)).lines["Protein (%)"].uses, (await list(third)).lines["Temperature (°C)"].uses.includes("sample")], [["reference", "other", "out"], true]);
  await third.click("#columns-cancel");
  await settled(third);
  await third.evaluate((key) => localStorage.removeItem(`patworks-online:${key}:columns:v1`), FILE);
  await third.reload();
  await idle(third);
  await third.setInputFiles("#spectra-open", asCsv(WIDE, "wide.csv"));
  await third.waitForSelector("#columns-dialog[open]");
  check("... also when the note of what was chosen is lost", [(await list(third)).lines["Moisture (%)"].uses, (await list(third)).lines["Protein (%)"].uses.includes("sample"), (await third.textContent("#columns-dialog")).includes(MARK)], [["reference", "other", "out"], false, false]);
  await left.close();

  // Hidden in another tab while the list is open.
  const tabs = await newContext();
  const [one, two] = [await go(tabs), await go(tabs)];
  await open(one, asCsv(WIDE, "wide.csv"), CHOICE);
  await two.setInputFiles("#spectra-open", asCsv(WIDE, "wide.csv"));
  await two.waitForSelector("#columns-dialog[open]");
  await two.selectOption('[data-column="Protein (%)"]', "reference");
  await two.selectOption('[data-column="Moisture (%)"]', "sample");
  await one.check("#blind");
  await idle(one);
  await two.click("#columns-open");
  await two.waitForFunction(() => /hidden now/.test(document.getElementById("columns-said").textContent));
  check("hidden in another tab while the list is open: said, and not opened so", [(await list(two)).said, (await list(two)).lines["Moisture (%)"].use], ['The test results of this file are hidden now, so "Moisture (%)" cannot be used so.', "other"]);
  await proceed(two);
  check("... then it opens hidden", (await study(two)).hidden);
  // A split chosen in the page and hidden, with other columns.
  await tabs.close();

  const split = await newContext();
  const tab = await go(split);
  await open(tab, asCsv(WIDE, "wide.csv"), { ...CHOICE, Operator: "sample" });
  await tab.click("#split-toggle");
  await tab.waitForSelector("#split-preview");
  if (await tab.isVisible("#split-replace")) await tab.check("#split-replace");
  await tab.click("#split-preview");
  await applySplitCard(tab, { blind: true });
  const chosen = await study(tab);
  check("a split of this study has its key, and is hidden", [chosen.key.startsWith(`${readKey(FILE, "Moisture (%)")}~split-`), chosen.hidden], [true, true]);
  check("... the code reads the columns, chooses the split and gives the same results", [(await tab.textContent("#code")).includes('response: "Moisture (%)", samples: ["Operator", "Time", "Temperature (°C)"]'), /^Same results/.test(await runCode(tab)) || (await tab.textContent("#code-status"))], [true, true]);
  check("... its file names both, and opens again", await (async () => {
    const saved = JSON.parse(await save(tab));
    return [saved.requires, saved.read?.response, /all \d+ saved predictions match/.test(await openAnalysis(tab, saved, "split.json")) || (await status(tab))];
  })(), [["split", "column-choice"], "Moisture (%)", true]);
  check("... whose record says both", (await tab.evaluate((key) => JSON.parse(localStorage.getItem(`patworks-online:${key}:logs:v4`)).name, chosen.key)).startsWith('wide.csv with "Moisture (%)" as the reference values, split chosen in the page'));
  await again(tab, { "Protein (%)": "reference" });
  check("... another reference then opens hidden", await study(tab).then(({ key, hidden, rmsep }) => [key, hidden, /\d/.test(rmsep)]), [readKey(FILE, "Protein (%)"), true, false]);
  await split.close();
});

// ---------------------------------------------------------------- instrument files, gaps
section("instrument files with a table, and gaps", async () => {
  const context = await newContext();
  const page = await go(context);
  const jdx = rows.map((row, i) => ({ name: `M${i + 1}.jdx`, mimeType: "text/plain", buffer: Buffer.from([`##TITLE=M${i + 1}`, "##JCAMP-DX=4.24", "##DATA TYPE=NEAR INFRARED SPECTRUM", "##XUNITS=NANOMETERS", "##YUNITS=ABSORBANCE", "##XFACTOR=1", "##YFACTOR=1", `##FIRSTX=${AXIS[0]}`, `##LASTX=${AXIS.at(-1)}`, `##NPOINTS=${AXIS.length}`, `##FIRSTY=${row[0]}`, "##XYDATA=(X++(Y..Y))", ...AXIS.map((x, j) => `${x} ${i === 4 && j === 7 ? "?" : row[j]}`), "##END="].join("\n")) }));
  const table = ["Sample;role;Moisture (%);Protein (%);Operator;Batch;Run", ...rows.map((_, i) => [`M${i + 1}`, test(i) ? "test" : "calibration", String(y[i]).replace(".", ","), String(protein(i)).replace(".", ","), site(i), `B${i % 5}`, `R${i % 4}`].join(";"))].join("\n");
  const files = [...jdx, { name: "lab.csv", mimeType: "text/csv", buffer: Buffer.from(table) }];
  await page.setInputFiles("#spectra-open", files);
  await page.waitForSelector("#columns-dialog[open]");
  check("the columns of the table", [uses(await list(page)), (await page.textContent("#columns-dialog")).includes("32 JCAMP-DX files and lab.csv: say what each column of lab.csv holds.")], [{ "Moisture (%)": "other", "Protein (%)": "other", Operator: "sample", Batch: "batches", Run: "sample" }, true]);
  await page.selectOption('[data-column="Moisture (%)"]', "reference");
  await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await page.click("#columns-open");
  await page.waitForSelector("#ask[open]");
  check("then the gaps are asked about", /1 point without a value|1 gap/.test(await page.textContent("#ask-text")) || (await page.textContent("#ask-text")));
  await page.click("#ask-no");
  check("... not filled: not opened, and nothing is remembered of the columns", [/their gaps were not filled\. Nothing changed\.$/.test(await settled(page)) || (await status(page)), await page.evaluate(() => Object.keys(localStorage).some((key) => key.endsWith(":columns:v1")))], [true, false]);
  await page.setInputFiles("#spectra-open", files);
  await chooseColumns(page, { "Moisture (%)": "reference" });
  await page.waitForSelector("#ask[open]");
  await page.click("#ask-yes");
  check("opened", /^Opened 32 JCAMP-DX files and lab\.csv: 32 spectra of 40 points/.test(await settled(page)) || (await status(page)));
  const first = await study(page);
  check("the code reads the table so, and gives the same results", [(await page.textContent("#code")).includes('{ name: "lab.csv", response: "Moisture (%)", samples: ["Operator", "Run"] })'), /^Same results/.test(await runCode(page))], [true, true]);
  const saved = JSON.parse(await save(page));
  check("the file names the gaps and the columns, and opens again", [saved.requires, /all \d+ saved predictions match/.test(await openAnalysis(page, saved, "lab.json")) || (await status(page))], [["batches", "filled-gaps", "column-choice"], true]);
  await again(page, { "Protein (%)": "reference" });
  const second = await study(page);
  check("Columns…: the gaps are not asked about again; another study of the same files", [second.key.split("~")[0], second.key === first.key, second.rmsecv === first.rmsecv, await page.evaluate(() => /filled/.test(document.getElementById("lede").textContent))], [first.key.split("~")[0], false, false, true]);
  check("... whose code gives the same results", /^Same results/.test(await runCode(page)) || (await page.textContent("#code-status")));
  check("a spectrum without a row in the table: the page's words", /^32 JCAMP-DX files and lab\.csv were not opened: 1 spectrum has no row in lab\.csv \(M32\)\./.test(await open(page, [...jdx, { name: "lab.csv", mimeType: "text/csv", buffer: Buffer.from(table.split("\n").slice(0, -1).join("\n")) }], { "Moisture (%)": "reference" })) || (await status(page)));
  await context.close();
});

// ---------------------------------------------------------------- where it stands, and without the network
section("the button, where it stands", async () => {
  for (const [width, height] of [[1024, 768], [768, 1024], [375, 700]]) {
    const context = await newContext({ viewport: { width, height } });
    const page = await go(context);
    await open(page, asCsv(WIDE, "a-file-with-a-rather-long-name-of-its-own.csv"), CHOICE);
    await page.evaluate(() => globalThis.staged?.go("data"));
    const at = await page.evaluate(() => {
      const [button, text] = [document.getElementById("columns-change"), document.getElementById("lede")].map((element) => element.getBoundingClientRect());
      return { tall: button.height >= 44, inside: button.right <= innerWidth && button.left >= 0, apart: text.right <= button.left, wide: document.documentElement.scrollWidth <= innerWidth };
    });
    check(`${width}x${height}: beside the name of the study, 44 px high, in the window`, at, { tall: true, inside: true, apart: true, wide: true });
    await page.tap("#columns-change");
    await page.waitForSelector("#columns-dialog[open]");
    check("... a tap opens the list", (await list(page)).open);
    await page.tap("#columns-cancel");
    await settled(page);
    await context.close();
  }
});

section("without the network", async () => {
  if (browserName === "chromium") {
    const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
    const page = await go(context);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(async () => (await caches.keys()).length > 0, null, { timeout: 30000 });
    await page.reload();
    await idle(page);
    await context.setOffline(true);
    check("offline, the first file with several columns: the list is there", /^Opened wide\.csv/.test(await open(page, asCsv(WIDE, "wide.csv"), CHOICE)) || (await status(page)));
    await context.close();
  }
  const context = await newContext();
  const page = await go(context);
  await context.route("**/columns-card.js", (route) => route.abort());
  const before = await everything(page);
  const said = await open(page, asCsv(WIDE, "wide.csv"));
  check("the list cannot load: said, with what to do, and nothing changes", [/^wide\.csv was not opened: the list of its columns could not be loaded \(.*\)\. Reload the page while online, then open it again\. Nothing changed\.$/.test(said) || said, (await everything(page)) === before], [true, true]);
  check("... other files open", /^Opened plain\.csv/.test(await open(page, asCsv(file({ "Moisture (%)": moisture }), "plain.csv"))) || (await status(page)));
  await context.close();
});

check("there is a section of that name", sections.some(([name]) => name.includes(only)));
for (const [name, run] of sections) {
  if (!name.includes(only)) continue;
  console.log(`\n${name}`);
  try {
    await run();
  } catch (error) {
    check(`${name}: went to its end`, error.stack, "");
  }
}
console.log("");
check("no page logged an error", errors, []);
await browser.close();
close();
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("The columns of a file: all checks passed.");
