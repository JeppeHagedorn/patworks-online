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
//     and an earlier page refuses them; the Monitoring view reads the spectra
//     with those columns, and hides there what the page hides;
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
    check("... text cannot be the reference values", shown.lines.Operator.uses, ["batches", "classes", "sample", "other", "out"]);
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
  check("the page says what the columns are used for", /\. "Fat \(%\)" holds the reference values; sample information: "Operator"; other reference values: "Moisture \(%\)"\. /.test(await status(page)) || (await status(page)));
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
  check("opened, with what the columns are used for", said.includes('"Moisture (%)" holds the reference values; "Operator" the batches; sample information: "Time" and "Temperature (°C)"; other reference values: "Protein (%)"; left out: "Remark".') || said);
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

// ---------------------------------------------------------------- what the columns are used for
/** Open the table of the samples; its headers, how it is sorted, and its lines as text. */
const samples = async (page) => {
  await page.waitForSelector("#samples-card:not([hidden])", { state: "attached" });
  await page.evaluate(() => (document.getElementById("samples-card").open = true));
  await page.waitForSelector("#table-samples tbody tr", { state: "attached" });
  return page.evaluate(() => ({
    headers: [...document.querySelectorAll("#table-samples thead button")].map((button) => button.textContent.replace(/ [▲▼]$/, "")),
    sorted: [...document.querySelectorAll("#table-samples th")].map((cell) => cell.getAttribute("aria-sort")),
    lines: [...document.querySelectorAll("#table-samples tbody tr")].map((line) => [...line.cells].map((cell) => cell.textContent)),
    said: document.getElementById("samples-said").textContent,
    count: document.querySelector("#samples-card .log-pages").hidden ? null : document.querySelector("#samples-card .log-pages .hint").textContent,
    marked: [...document.querySelectorAll("#table-samples tr.selected")].map((line) => line.cells[0].textContent),
  }));
};
/** Tap a header of that table; what it then holds. */
const sortBy = async (page, name) => {
  await page.evaluate((header) => [...document.querySelectorAll("#table-samples thead button")].find((button) => button.textContent.replace(/ [▲▼]$/, "") === header).click(), name);
  return samples(page);
};
const cellsOf = (shown, header) => shown.lines.map((line) => line[shown.headers.indexOf(header)]);
const colourBy = async (page, header) => {
  await page.selectOption("#colour-by", header);
  await idle(page);
};
/** Colour by: its choices with those that are off, the one in use, and what the page says of it. */
const colours = (page) =>
  page.evaluate(async () => {
    await globalThis.staged?.show(document.getElementById("ramp")); // (of what is not on display WebKit tells the style it had before)
    const text = (id) => {
      const legend = document.getElementById(id).cloneNode(true);
      legend.querySelectorAll("[hidden]").forEach((mark) => mark.remove());
      return legend.hidden ? null : legend.textContent;
    };
    return {
      choices: [...document.querySelectorAll("#colour-by option")].map((option) => (option.disabled ? `off: ${option.text}` : option.text)),
      now: document.getElementById("colour-by").value,
      legends: [text("colour-legend-spectra"), text("colour-legend-pca")],
      ramp: getComputedStyle(document.getElementById("ramp")).visibility === "visible",
      labels: ["chart-spectra", "chart-scores"].map((id) => document.getElementById(id).getAttribute("aria-label")),
      hint: document.getElementById("pca-hint").textContent.split(". ")[0],
    };
  });
/** The colour in the middle of a point of the PCA scores, and what the page says of it under the mouse. */
const pointOf = async (page, set, index) => {
  await page.evaluate(async () => {
    await globalThis.staged?.go("explore");
    document.getElementById("chart-scores").scrollIntoView({ block: "center" });
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))); // (a stage draws its plots when it is shown)
  });
  const at = await page.evaluate(([part, i]) => globalThis.patworksPage.point("scores", part, i), [set, index]);
  const colour = await page.evaluate(({ x, y }) => {
    const canvas = document.getElementById("chart-scores");
    const box = canvas.getBoundingClientRect();
    const scale = canvas.width / box.width;
    return `#${[...canvas.getContext("2d").getImageData(Math.round((x - box.left) * scale), Math.round((y - box.top) * scale), 1, 1).data.slice(0, 3)].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  }, at);
  await page.mouse.move(at.x, at.y);
  const tip = await page.evaluate(() => (document.getElementById("tooltip").hidden ? "" : document.getElementById("tooltip").innerText));
  await page.mouse.move(2, 2);
  return { colour, tip };
};
/** A CSV file of the Export list, by its lines as { header: cell }. (What the page offers, taken before it is stored: Chromium stops a page that stores a tenth file.) */
const exported = async (page, name) => {
  const text = await page.evaluate(async (which) => {
    const [make, press] = [URL.createObjectURL, HTMLAnchorElement.prototype.click];
    let file = null;
    URL.createObjectURL = (blob) => ((file = blob), make.call(URL, blob));
    HTMLAnchorElement.prototype.click = () => {};
    document.querySelector(`[data-export="${which}"]`).click();
    [URL.createObjectURL, HTMLAnchorElement.prototype.click] = [make, press];
    return file.text();
  }, name);
  const [header, ...lines] = text.trim().split("\n").map((line) => line.split(","));
  return { text, header, lines: lines.map((cells) => Object.fromEntries(cells.map((cell, k) => [header[k], cell]))) };
};
const SITES = { "Site": (i) => (i === 5 ? "" : site(i)), "Lot": (i) => ["1.1", "1.10", "2.0"][Math.floor(i / 3) % 3], Code: (i) => `c${i}`, "=SUM(A1)": (i) => (i === 2 ? "=1+1" : `n${i % 2}`) };
const MANY = file({ "Moisture (%)": moisture, "Protein (%)": protein, Operator: COLUMNS.Operator, Time: COLUMNS.Time, "Temperature (°C)": COLUMNS["Temperature (°C)"], ...SITES });
const MANY_USES = { ...CHOICE, Remark: undefined, Site: "sample", Lot: "sample", Code: "sample", "=SUM(A1)": "sample" };
delete MANY_USES.Remark;
const PALETTE = ["#257de0", "#f47230", "#00b894"];

section("the table Samples", async () => {
  const context = await newContext({ viewport: { width: 768, height: 1024 } });
  const page = await go(context);
  check("beer has neither the table nor Colour by", [await page.isVisible("#samples-card"), await page.$("#colour-by")], [false, null]);
  await open(page, asCsv(MANY, "many.csv"), MANY_USES);
  const closed = await page.waitForSelector("#samples-card:not([hidden])", { state: "attached" }).then(() => page.evaluate(() => [document.getElementById("samples-card").open, document.querySelectorAll("#table-samples tr").length]));
  check("it is closed, and made when it is opened", closed, [false, 0]);
  const shown = await samples(page);
  check("its columns: those of the file, with the set, the reference values and the batches", shown.headers, ["Sample", "Set", "Moisture (%)", "Batch (Operator)", "Protein (%)", "Time", "Temperature (°C)", "Site", "Lot", "Code", "=SUM(A1)"]);
  check("every line as in the file, in its order", shown.lines, rows.map((_, i) => [`M${i + 1}`, test(i) ? "test" : "calibration", String(y[i]), COLUMNS.Operator(i), String(protein(i)), COLUMNS.Time(i), String(20 + (i % 5)), SITES.Site(i) || "–", SITES.Lot(i), `c${i}`, SITES["=SUM(A1)"](i)]));
  check("nothing is sorted yet", new Set(shown.sorted).size, 1);
  const up = await sortBy(page, "Moisture (%)");
  const down = await sortBy(page, "Moisture (%)");
  const order = rows.map((_, i) => i).sort((a, b) => y[a] - y[b] || a - b).map((i) => String(y[i]));
  check("a tap sorts by the numbers, a second the other way round", [cellsOf(up, "Moisture (%)"), up.sorted[2], cellsOf(down, "Moisture (%)"), down.sorted[2]], [order, "ascending", order.slice().reverse(), "descending"]);
  check("... text in natural order", cellsOf(await sortBy(page, "Sample"), "Sample"), rows.map((_, i) => `M${i + 1}`));
  await sortBy(page, "Site");
  check("... a sample without an entry comes last, both ways", [cellsOf(await samples(page), "Sample").at(-1), cellsOf(await sortBy(page, "Site"), "Sample").at(-1)], ["M6", "M6"]);
  await page.tap("#table-samples tbody tr:nth-child(2) td:nth-child(2)");
  const second = await samples(page);
  check("a tap on a line selects its spectrum", [second.marked, (await page.textContent("#selection-text")).includes(`sample ${second.lines[1][0]} `) || (await page.textContent("#selection-text"))], [[second.lines[1][0]], true]);
  await page.click("#selection-clear");
  check("... cleared elsewhere, it is not marked here", (await samples(page)).marked, []);
  await page.evaluate(() => ((document.getElementById("exclude-id").value = "M1"), document.getElementById("exclude-id-button").click()));
  await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length === 1);
  await idle(page);
  check("an excluded sample says so", (await samples(page)).lines.find(([id]) => id === "M1")[1], "calibration, excluded");
  const places = await page.evaluate(async () => {
    await globalThis.staged?.go("data");
    const high = (selector) => Math.min(...[...document.querySelectorAll(selector)].map((element) => element.getBoundingClientRect().height));
    return { wide: document.documentElement.scrollWidth <= innerWidth, headers: high("#table-samples thead button") >= 44, lines: high("#table-samples tbody button") >= 44 };
  });
  check("its headers and lines are 44 px high, and it scrolls in its card", places, { wide: true, headers: true, lines: true });

  // Pages of 50.
  const more = synthetic({ count: 120, axis: AXIS, seed: 7 });
  const long = [["id", "role", "Moisture (%)", "Fat (%)", "Day", ...AXIS], ...more.rows.map((row, i) => [`S${i + 1}`, "calibration", more.y[i], i, (i * 7) % 120, ...row.map((v) => v.toFixed(5))])].map((line) => line.join(",")).join("\n");
  await open(page, asCsv(long, "long.csv"), { "Moisture (%)": "reference", "Fat (%)": "other", Day: "sample" });
  const [a, b, c] = [await samples(page), await (async () => { await page.click("#samples-card .log-pages button:nth-child(2)"); return samples(page); })(), await (async () => { await page.click("#samples-card .log-pages button:nth-child(2)"); return samples(page); })()];
  check("120 samples: 50, 50 and 20 on a page", [a, b, c].map(({ count, lines }) => [count, lines.length, lines[0][0]]), [["1–50 of 120", 50, "S1"], ["51–100 of 120", 50, "S51"], ["101–120 of 120", 20, "S101"]]);
  check("... the keyboard stays there when a button has no further page", await page.evaluate(() => document.activeElement.textContent), "Previous");
  const days = await sortBy(page, "Day");
  check("... sorted: from the first page, over all samples", [days.count, cellsOf(days, "Day").slice(0, 4)], ["1–50 of 120", ["0", "1", "2", "3"]]);
  await click(page, "study-beer");
  check("back to beer: both are gone", [await page.isVisible("#samples-card"), await page.isVisible("#colour-by")], [false, false]);
  await context.close();
});

section("Colour by", async () => {
  const context = await newContext();
  const page = await go(context);
  await open(page, asCsv(MANY, "many.csv"), MANY_USES);
  await page.waitForSelector("#colour-by", { state: "attached" });
  const first = await colours(page);
  check("the reference values first, then the columns; one with too many values is off and says why", first.choices, ["Moisture", "Protein (%)", "Operator", "Time", "Temperature (°C)", "Site", "Lot", "off: Code has 32 values; colours tell 8 apart", "=SUM(A1)"]);
  check("... by the reference values, as before", [first.now, first.legends, first.ramp, first.labels[1]], ["", [null, null], true, "PCA score plot, coloured by Moisture"]);
  await colourBy(page, "Site");
  const text = await colours(page);
  check("by a text: the legends, the hint and the spoken descriptions name the column", [text.legends, text.ramp, text.labels, text.hint], [["Site:AarhusOdenseVejleno entry", "Site:AarhusOdenseVejleno entryCalibration (filled)Test (hollow)"], false, ["Spectra of the calibration and test samples, coloured by Site", "PCA score plot, coloured by Site"], "Coloured by Site"]);
  // (M1, M2, M3 are the first three calibration samples; M6, the fifth, has no entry.)
  const seen = [];
  for (const k of [0, 1, 2]) seen.push(await pointOf(page, "cal", k));
  const [red, green, blue] = [1, 3, 5].map((at) => (colour) => parseInt(colour.slice(at, at + 2), 16));
  const alike = (a, b) => [red, green, blue].every((part) => Math.abs(part(a) - part(b)) <= 3); // (a browser may round the colours of a canvas)
  check("... a colour for each value, as the classes have", seen.map(({ colour }) => PALETTE.find((one) => alike(one, colour)) ?? colour), PALETTE);
  check("... and what the mouse says of a point: the reference value and the column", seen[1].tip.replace(/\s+/g, " ").includes(`Moisture ${y[1].toFixed(2)} % Site Odense`) || seen[1].tip);
  const none = await pointOf(page, "cal", 4);
  check("... a sample without an entry is grey", [PALETTE.some((one) => alike(one, none.colour)), /Site\s+no entry/.test(none.tip)], [false, true]);
  await colourBy(page, "Temperature (°C)");
  const number = await colours(page);
  check("by numbers: the ramp, from the least to the largest", [number.legends, number.ramp], [["Temperature (°C):2024", "Temperature (°C):2024CalibrationTest"], false]);
  await colourBy(page, "Time");
  check("by times, as they are written", (await colours(page)).legends[0], "Time:2026-01-01 08:302026-01-28 08:30");
  await colourBy(page, "Protein (%)");
  check("by other reference values, while nothing is hidden", (await pointOf(page, "test", 0)).tip.includes(MARK));
  check("the choice is not saved", /colou?r/i.test(await save(page)), false);
  await colourBy(page, "Operator");
  await again(page, { Operator: "sample" });
  check("the file with other columns begins with the reference values", (await colours(page)).now, "");
  await again(page, { "Moisture (%)": "out", "Protein (%)": "out", Operator: "classes" });
  check("a classifier keeps the colours of its classes", [await page.isVisible("#colour-by"), await page.getAttribute("#chart-scores", "aria-label")], [false, "PCA score plot, coloured and shaped by true class"]);
  const classed = await samples(page);
  check("... and its table has the classes, and no reference values", [classed.headers.slice(0, 4), classed.lines[0][2]], [["Sample", "Set", "Operator", "Time"], "Bo"]);
  await context.close();
});

section("batches from a column", async () => {
  const context = await newContext();
  const page = await go(context);
  await open(page, asCsv(MANY, "many.csv"), MANY_USES);
  const choices = () => page.evaluate(() => [...document.getElementById("batch-source").options].map((option) => option.text));
  check("the column is among the choices of batches", await choices(), ['Column "Operator"', "No batches", "Column of the file…", "Table of ids and batches…", "Pattern in the sample ids…", "Runs of rows…"]);
  await page.selectOption("#batch-source", "samples");
  await page.waitForSelector("#batch-given");
  check("the columns that can be batches: sample information", await page.evaluate(() => [...document.getElementById("batch-given").options].map((option) => option.value)), ["Time", "Temperature (°C)", "Site", "Lot", "Code", "=SUM(A1)"]);
  const wide = await page.evaluate(() => { const [list, panel] = ["batch-given", "batch-panel"].map((id) => document.getElementById(id)); list.add(new Option("a header of the file that is much longer than the panel, sixty in all", "x")); list.value = "x"; const inside = list.getBoundingClientRect().right <= panel.getBoundingClientRect().right; list.lastElementChild.remove(); return inside; });
  check("... as wide as the panel at most", wide);
  await page.selectOption("#batch-given", "Site");
  check("one with a missing entry: which samples, and it cannot be used", [await page.textContent("#batch-preview"), await page.isDisabled("#batch-apply")], ["1 sample has no Site (M6); every sample needs a batch.", true]);
  await page.selectOption("#batch-given", "Lot");
  check("lots as they are written: 1.1 is not 1.10", (await page.textContent("#batch-preview")).startsWith('Column "Lot": 3 batches in the 32 samples, 9–12 each: 1.1 (12), 1.10 (11), 2.0 (9).') || (await page.textContent("#batch-preview")));
  check("... 44 px high", await page.evaluate(() => ["batch-given", "batch-apply"].every((id) => document.getElementById(id).getBoundingClientRect().height >= 44)));
  await page.click("#batch-apply");
  await page.waitForFunction(() => document.getElementById("batch-source").value === "given");
  await idle(page);
  const waits = await samples(page);
  check("refused at first, as it splits the batches of the file's own column: the table shows those of the model on screen", [await page.isVisible("#batch-refusal"), waits.headers[3], cellsOf(waits, "Batch (Operator)")], [true, "Batch (Operator)", rows.map((_, i) => COLUMNS.Operator(i))]);
  await page.fill("#batch-reason", "lots of one supplier");
  await page.click("#batch-anyway");
  await idle(page);
  check("used: the choice and the line under it name the column", [(await choices()).slice(0, 2), (await page.textContent("#batch-line")).includes('These batches come from the column "Lot", not from that read as the batches: they last as long as this page or a saved analysis.') || (await page.textContent("#batch-line"))], [['Column "Operator"', 'Column "Lot"'], true]);
  check("... every sample has the batch of its line", await page.evaluate(() => Object.fromEntries(globalThis.patworksPage.batches().entries.map(({ batch, set, rows: count }) => [`${batch} ${set}`, count]).sort())), Object.fromEntries(["1.1", "1.10", "2.0"].flatMap((lot) => [[`${lot} cal`, rows.filter((_, i) => !test(i) && SITES.Lot(i) === lot).length], [`${lot} test`, rows.filter((_, i) => test(i) && SITES.Lot(i) === lot).length]]).sort()));
  const table = await samples(page);
  check("... also in the table, which keeps the column of the file", [table.headers.slice(3, 6), cellsOf(table, "Batch (Lot)"), cellsOf(table, "Operator")], [["Batch (Lot)", "Protein (%)", "Operator"], rows.map((_, i) => SITES.Lot(i)), rows.map((_, i) => COLUMNS.Operator(i))]);
  check("... and in the CSV files", await exported(page, "predictions").then(({ header, lines }) => [header.slice(-9), lines.every((line) => line.batch === SITES.Lot(Number(line.id.slice(1)) - 1) && line.Operator === COLUMNS.Operator(Number(line.id.slice(1)) - 1))]), [["batch", "Protein (%)", "Operator", "Time", "Temperature (°C)", "Site", "Lot", "Code", "'=SUM(A1)"], true]);
  check("the code gives the same results", /^Same results/.test(await runCode(page)) || (await page.textContent("#code-status")));
  const saved = JSON.parse(await save(page));
  check("the saved file says where they are from, in words that earlier pages know", [saved.requires, saved.batches.source, saved.batches.name, saved.batches.labels.M4], [["batches", "column-choice"], { kind: "column", column: "Lot" }, "Lot", "1.10"]);
  check("... it opens again", [/all \d+ saved predictions match/.test(await openAnalysis(page, saved, "lots.json")) || (await status(page)), (await choices())[1]], [true, "From the saved analysis (Lot)"]);
  await page.selectOption("#batch-source", "column");
  await idle(page);
  check("the column read as the batches is back", (await samples(page)).headers[3], "Batch (Operator)");
  await context.close();
});

section("the columns in the CSV files", async () => {
  const context = await newContext();
  const page = await go(context);
  await open(page, asCsv(file({ "Moisture (%)": moisture, batch: COLUMNS.Operator }), "narrow.csv"));
  const [narrow, points] = [await exported(page, "predictions"), await exported(page, "outliers")];
  check("a file without such columns: the batch, as before", [narrow.header.at(-1), points.header.at(-1)], ["batch", "batch"]);
  await open(page, asCsv(MANY, "many.csv"), MANY_USES);
  const [wide, wider] = [await exported(page, "predictions"), await exported(page, "outliers")];
  const added = ["Protein (%)", "Time", "Temperature (°C)", "Site", "Lot", "Code", "'=SUM(A1)"];
  check("with them: the same columns first, with the same entries, then those of the file", [wide, wider].map(({ header, text }, k) => [header.slice(-7), text.split("\n").map((line) => line.split(",").slice(0, -7).join(",")).join("\n").trim() === [narrow, points][k].text.trim()]), [[added, true], [added, true]]);
  const row = (id) => wide.lines.find((line) => line.id === id);
  check("... every entry on the line of its sample, as the file has it", wide.lines.map((line) => added.map((name) => line[name])), wide.lines.map(({ id }) => { const i = Number(id.slice(1)) - 1; return [String(protein(i)), COLUMNS.Time(i), String(20 + (i % 5)), SITES.Site(i), SITES.Lot(i), `c${i}`, i === 2 ? "'=1+1" : `n${i % 2}`]; }));
  check("... an empty cell for a missing entry, and no formula", [row("M6").Site, row("M3")["'=SUM(A1)"]], ["", "'=1+1"]);
  // Names that the file of the page has too.
  await open(page, asCsv(file({ "Moisture (%)": moisture, "Fat (%)": moisture, fold: site, q: (i) => i }), "names.csv"), { "Moisture (%)": "reference", "Fat (%)": "out", fold: "sample", q: "sample" });
  check("a column called as one of the page's gets another name; without batches there is no batch", (await exported(page, "predictions")).header.slice(-3), ["q_beyond", "fold_1", "q_1"]);
  await context.close();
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
  check("... a column left out meanwhile is still kept from being shown, and so are the classes of a hidden study", [(await list(page)).lines["Protein (%)"].uses, (await list(page)).lines.Operator.uses], [["reference", "other", "out"], ["classes", "other", "out"]]);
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
  check("... another reference then opens hidden, with that split", await study(tab).then(({ key, hidden, rmsep }) => [key, hidden, /\d/.test(rmsep)]), [`${readKey(FILE, "Protein (%)")}~split-${chosen.key.slice(-16)}`, true, false]);
  await split.close();
});

section("hidden test results in the table, the colours, the batches and the files", async () => {
  // "Assay" is numbers whose test results are marked too: here sample information, in another tab the reference values.
  const assay = (i) => (test(i) ? `765.4${10 + i}` : (i % 6) + 1);
  const THIRD = file({ "Moisture (%)": moisture, "Protein (%)": protein, Assay: assay, Site: site, Remark: () => "x" });
  const USES = { "Moisture (%)": "reference", "Protein (%)": "other", Assay: "sample", Site: "sample", Remark: "out" };
  const ids = rows.map((_, i) => `M${i + 1}`);
  const tested = ids.filter((_, i) => test(i));
  /** Where a marked value is found: in all the page holds, a CSV file, the saved file. */
  const found = async (page, mark) => {
    const places = await page.evaluate((text) => ([document.documentElement.outerHTML, ...[...document.querySelectorAll("input, textarea, select")].map((field) => field.value)].join("\n").includes(text) ? ["page"] : []), mark);
    for (const name of ["predictions", "outliers", "pca-scores"]) if ((await exported(page, name)).text.includes(mark)) places.push(name);
    if ((await save(page)).includes(mark)) places.push("saved file");
    return places;
  };
  const hiddenIn = (shown, header) => shown.lines.filter((line) => line[shown.headers.indexOf(header)] === "hidden (blind)").map(([id]) => id);
  const context = await newContext();
  const page = await go(context);
  await open(page, asCsv(THIRD, "third.csv"), USES);
  await samples(page);
  await sortBy(page, "Protein (%)");
  await colourBy(page, "Protein (%)");
  check("not hidden: the test results are in the table and the files", [hiddenIn(await samples(page), "Protein (%)"), await found(page, MARK)], [[], ["page", "predictions", "outliers"]]);
  const tip = (await pointOf(page, "test", 0)).tip;
  await page.evaluate(() => (document.getElementById("samples-card").open = false));
  await page.check("#blind");
  await idle(page);
  check("hidden while the table is closed: nothing of it is left in the page, nor of a tooltip", [tip.includes(MARK), await found(page, MARK)], [true, []]);
  const hidden = await samples(page);
  check("hidden: those of the other column and of the reference say so, sample information does not", ["Protein (%)", "Moisture (%)", "Assay", "Site"].map((name) => hiddenIn(hidden, name)), [tested, tested, [], []]);
  check("... the table says why", /^Tap a header .* Test results of this file are hidden: /.test(hidden.said));
  check("... sorted by them, they come last as in the file", cellsOf(hidden, "Sample").slice(-8), tested);
  for (const name of ["Protein (%)", "Moisture (%)", "Moisture (%)"]) await sortBy(page, name).then((shown) => check(`... also by ${name}, ${shown.sorted.find((way) => way !== "none")}`, cellsOf(shown, "Sample").slice(-8), tested));
  const off = await colours(page);
  check("... they give no colour: the choice is off, and by the reference values again", [off.choices[1], off.now, off.labels[1]], ["off: Protein (%): hidden (blind)", "", "PCA score plot, coloured by Moisture"]);
  check("... they are nowhere", await found(page, MARK), []);
  check("... and their column is in no file", (await exported(page, "predictions")).header.slice(-2), ["Assay", "Site"]);
  check("the code does not read the column", (await page.textContent("#code")).includes("Protein"), false);
  await again(page, { "Moisture (%)": "out", Assay: "out", Site: "classes" });
  const classed = await samples(page);
  check("the classes of a hidden classifier are hidden in the table too", [classed.headers, hiddenIn(classed, "Site"), hiddenIn(classed, "Protein (%)")], [["Sample", "Set", "Protein (%)", "Site"], tested, tested]);
  await again(page, { "Moisture (%)": "reference" });
  check("... and beside reference values: no colour by them", [hiddenIn(await samples(page), "Site"), (await colours(page)).choices], [tested, ["Moisture", "off: Protein (%): hidden (blind)", "off: Site: hidden (blind)"]]);
  await context.close();

  // The same file with other columns, hidden in another tab.
  const tabs = await newContext();
  const [one, two] = [await go(tabs), await go(tabs)];
  await open(one, asCsv(THIRD, "third.csv"), USES);
  await samples(one);
  await sortBy(one, "Assay");
  await colourBy(one, "Assay");
  await open(two, asCsv(THIRD, "third.csv"), { ...USES, "Moisture (%)": "other", Assay: "reference" });
  check("another tab reads it with Assay: nothing is hidden", hiddenIn(await samples(one), "Assay"), []);
  await one.evaluate(() => globalThis.staged?.go("splits"));
  if (await one.isVisible("#batch-offer")) await one.click("#batch-offer");
  await one.selectOption("#batch-source", "samples");
  await one.waitForSelector("#batch-given");
  await one.selectOption("#batch-given", "Assay");
  const preview = await one.textContent("#batch-preview");
  // Not under a finger.
  const line = await one.evaluate(async () => {
    await globalThis.staged?.go("data");
    const button = document.querySelector("#table-samples tbody button");
    button.scrollIntoView({ block: "center" });
    const box = button.getBoundingClientRect();
    return { x: box.x + 10, y: box.y + 10, id: button.textContent };
  });
  await one.mouse.move(line.x, line.y);
  await one.mouse.down();
  await two.check("#blind");
  await idle(two);
  await one.waitForTimeout(500);
  const pressed = await one.evaluate(() => document.querySelector("#table-samples tbody button").textContent);
  await one.mouse.up();
  await one.waitForFunction(() => /are hidden/.test(document.getElementById("samples-said").textContent));
  await idle(one);
  const now = await samples(one);
  check("hidden there: hidden here too, once nothing is pressed; the press did its work", [pressed, hiddenIn(now, "Assay"), hiddenIn(now, "Protein (%)"), hiddenIn(now, "Moisture (%)"), now.marked], [line.id, tested, tested, tested, [line.id]]);
  check("... this study's own results stay shown, as they were", await study(one).then(({ hidden: own, rmsep }) => [own, /\d/.test(rmsep)]), [false, true]);
  check("... the order of the table does not follow them", cellsOf(now, "Sample").slice(-8), tested);
  const both = await colours(one);
  check("... neither column gives colours", [both.choices.slice(1), both.now], [["off: Protein (%): hidden (blind)", "off: Assay: hidden (blind)", "Site"], ""]);
  check("... nor are they in a file or in the page", [await found(one, "765.4"), await found(one, MARK)], [[], []]);
  check("... a preview of batches from the column is gone, and it cannot be used", [/^Column "Assay": /.test(preview), (await one.textContent("#batch-preview")).startsWith("Choose a column."), await one.isDisabled("#batch-apply")], [true, true, true]);
  await one.click("#batch-cancel");
  await one.click("#batch-offer");
  await one.selectOption("#batch-source", "samples");
  await one.waitForSelector("#batch-given");
  check("... nor is it among the columns for batches", await one.evaluate(() => [...document.getElementById("batch-given").options].map((option) => option.value)), ["Site"]);
  await one.click("#batch-cancel");
  await two.click("#reveal");
  await idle(two);
  await one.waitForFunction(() => !/are hidden/.test(document.getElementById("samples-said").textContent));
  check("locked there: shown here again", hiddenIn(await samples(one), "Assay"), []);
  await tabs.close();

  // Hidden in storage without a word to this page (it slept): asked again with the next drawing.
  const quiet = await newContext();
  const tab = await go(quiet);
  await open(tab, asCsv(THIRD, "third.csv"), USES);
  await samples(tab);
  const record = (key) => tab.evaluate((name) => localStorage.setItem(`patworks-online:${name}:logs:v4`, JSON.stringify({ v: 4, schema: 5, name: "third.csv", generation: 0, version: 1, resetAt: null, audit: true, blind: true, revealed: false, blindGen: 1, exposures: [], curation: [] })), key);
  await record(readKey(keyOf(THIRD), "Assay"));
  check("hidden in storage alone: the next tap asks", await sortBy(tab, "Assay").then((shown) => [hiddenIn(shown, "Assay"), cellsOf(shown, "Sample").slice(-8)]), [tested, tested]);
  check("... and so does a file", (await exported(tab, "predictions")).header.slice(-2), ["q_beyond", "Site"]);
  await quiet.close();

  // A split chosen in the page: its test samples too.
  const split = await newContext();
  const chosen = await go(split);
  await open(chosen, asCsv(THIRD, "third.csv"), USES);
  await chosen.click("#split-toggle");
  await chosen.waitForSelector("#split-preview");
  if (await chosen.isVisible("#split-replace")) await chosen.check("#split-replace");
  await chosen.click("#split-preview");
  await applySplitCard(chosen, { blind: true });
  const roles = await samples(chosen);
  const its = roles.lines.filter((cells) => cells[1] === "test").map(([id]) => id);
  const either = ids.filter((id) => its.includes(id) || tested.includes(id));
  check("a hidden split: its test samples and those of the file", [its.length > 0, its.some((id) => !tested.includes(id)), hiddenIn(roles, "Protein (%)"), hiddenIn(roles, "Moisture (%)")], [true, true, either, either]);
  check("... the marked results are nowhere", await found(chosen, MARK), []);
  await split.close();
});

/** Choose a split of the study on screen under Calibration and test; the ids of its test samples. */
const splitIt = async (page, { blind = true, method = null } = {}) => {
  await page.evaluate(() => globalThis.staged?.go("splits"));
  if (!(await page.isVisible("#split-preview"))) await page.click("#split-toggle");
  await page.waitForSelector("#split-preview");
  if (method) await page.selectOption("#split-method", method);
  if (await page.isVisible("#split-replace")) await page.check("#split-replace");
  await page.click("#split-preview");
  await applySplitCard(page, { blind });
  return page.evaluate(() => globalThis.patworksPage.split().split.testIds);
};
/** Press Restore the file's roles; what the card then says. */
const restoreIt = async (page) => {
  await page.evaluate(() => globalThis.staged?.go("splits"));
  if (!(await page.isVisible("#split-restore"))) await page.click("#split-toggle");
  await page.waitForSelector("#split-restore");
  if (await page.isVisible("#split-confirm")) await page.check("#split-confirm");
  await page.click("#split-restore");
  await page.waitForTimeout(100);
  await idle(page);
  return page.textContent("#split-status");
};
/** All that the page holds, says and writes: its document and fields, storage but for what others left there, the CSV files and the saved file. */
const allOf = async (page) => {
  const parts = [await page.evaluate(() => [document.documentElement.outerHTML, ...[...document.querySelectorAll("input, textarea, select")].map((field) => field.value), JSON.stringify(Object.entries(localStorage))].join("\n"))];
  for (const name of ["predictions", "outliers", "pca-scores"]) parts.push((await exported(page, name)).text);
  parts.push(await page.evaluate(() => (document.getElementById("export-batches").hidden ? "" : "batches")).then(async (there) => (there ? (await exported(page, "batches")).text : "")));
  await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
  const offered = page.waitForEvent("download", { timeout: 4000 }).then(async (one) => readFileSync(await one.path(), "utf8"), () => "");
  await page.click("#analysis-save");
  if (/^Not saved/.test(await status(page))) return parts.join("\n");
  parts.push(await offered);
  return parts.join("\n");
};

section("a split chosen in the page, hidden with other columns", async () => {
  // Every value of the two columns is told from all other numbers of the page, whichever samples a split takes.
  const wet = (i) => `${y[i].toFixed(1)}${1000 + i}`;
  const fat = (i) => `${(20 - y[i] / 2).toFixed(1)}${5000 + i}`;
  for (const roles of [false, true]) {
    const text = file({ Moisture: wet, Protein: fat, Site: site });
    const content = roles ? text : text.split("\n").map((line) => line.replace(/^([^,]*),[^,]*/, "$1")).join("\n");
    const what = roles ? "a file with roles" : "a file without roles";
    const context = await newContext();
    const page = await go(context);
    await open(page, asCsv(content, "own.csv"), { Moisture: "reference", Protein: "other", Site: "sample" });
    const ids = await splitIt(page);
    const digest = (await study(page)).key.slice(-16);
    const seen = async () => {
      await samples(page);
      const all = await allOf(page);
      return ids.map((id) => Number(id.slice(1)) - 1).filter((i) => all.includes(wet(i)) || all.includes(fat(i))).map((i) => `M${i + 1}`);
    };
    check(`${what}: its split is hidden`, [(await study(page)).hidden, await seen()], [true, []]);
    // Another column of classes beside the same reference; another reference; and the file picked again.
    const said = await again(page, { Site: "classes" });
    const classed = await study(page);
    check("... with other classes: the same split, hidden, and none of its results anywhere", [classed.key, classed.hidden, classed.log, await seen()], [`${readKey(keyOf(content), "Moisture", "Site")}~split-${digest}`, true, ["opened with its test results hidden, as they are with other columns of the file"], []]);
    check("... the page says so", said.includes("A split chosen in this page for this file hides its test results with other columns, so it is in use here too.") || said);
    check("... and so does its log", await page.evaluate(() => globalThis.patworksPage.state().curationLog.map(({ action, reason }) => [action, reason])), [["split applied", "hidden with other columns of the file"]]);
    check("... stored under its own key", await page.evaluate((key) => JSON.parse(localStorage.getItem(`patworks-online:${key}:logs:v4`)).curation.length, classed.key), 1);
    await page.reload();
    await idle(page);
    await open(page, asCsv(content, "own.csv"), { Moisture: "other", Protein: "reference", Site: "other" });
    const other = await study(page);
    check("... with the other reference, after a reload: the same", [other.key, other.hidden, await seen()], [`${readKey(keyOf(content), "Protein")}~split-${digest}`, true, []]);
    // It cannot be changed here while it is hidden there.
    const refused = await restoreIt(page);
    check("... the file's roles cannot be restored while they would show it", [refused, (await study(page)).key], ['Not restored: a split of this file hides its test results with "Moisture" as the reference values, and with "Moisture" as the reference values and "Site" as the classes, and until they are shown there the file opens with that split, whatever its columns, not with its own roles. With those columns, lock and show the test results first. Nothing changed.', other.key]);
    // Another choice of test samples would show them too.
    await page.evaluate(() => globalThis.staged?.go("splits"));
    if (!(await page.isVisible("#split-preview"))) await page.click("#split-toggle");
    await page.waitForSelector("#split-preview");
    await page.selectOption("#split-method", "kennard-stone");
    if (await page.isVisible("#split-replace")) await page.check("#split-replace");
    await page.click("#split-preview");
    await page.waitForFunction(() => !document.getElementById("split-apply").hidden, null, { timeout: 30000 });
    if (await page.isVisible("#split-confirm")) await page.check("#split-confirm");
    await page.click("#split-apply");
    await page.waitForFunction(() => /Not applied/.test(document.getElementById("split-status").textContent));
    check("... nor another split applied", [(await page.textContent("#split-status")).trim(), (await study(page)).key], ['Not applied: a split of this file hides its test results with "Moisture" as the reference values, and with "Moisture" as the reference values and "Site" as the classes, so no other split can replace it while they are hidden here too. Lock and show the test results first, with those columns or with these. Nothing changed.', other.key]);
    // Locked here: shown here, and only here.
    await click(page, "reveal");
    check("... locked with one reference, the other stays hidden", [(await study(page)).hidden, await again(page, { Moisture: "reference", Protein: "other" }).then(() => study(page)).then(({ key, hidden }) => [key, hidden]), await seen()], [false, [`${readKey(keyOf(content), "Moisture")}~split-${digest}`, true], []]);
    if (roles) {
      // Two sets of test samples, hidden with two choices of columns: a third choice hides them both, or does not open.
      const third = await newContext();
      const tab = await go(third);
      await open(tab, asCsv(content, "own.csv"), { Moisture: "reference", Protein: "other", Site: "sample" });
      await tab.check("#blind");
      await idle(tab);
      await again(tab, { Moisture: "other", Protein: "reference" });
      await click(tab, "reveal");
      await splitIt(tab);
      const both = await study(tab);
      const no = await again(tab, { Site: "classes" });
      check("different test samples hidden with two choices of columns: a third is refused, and why", [no, (await study(tab)).key], ['own.csv was not opened: different test samples of this file are hidden with "Moisture" as the reference values, and with "Protein" as the reference values, and no one split hides them all. With those columns, lock and show the test results first. Nothing changed.', both.key]);
      await again(tab, { Moisture: "reference", Protein: "other" });
      check("... the two open as they were", await study(tab).then(({ key, hidden }) => [key, hidden]), [readKey(keyOf(content), "Moisture"), true]);
      await third.close();
    } else {
      // Locked with every choice of columns that it was hidden with: the roles are free again.
      await click(page, "reveal");
      await again(page, { Site: "classes" });
      await click(page, "reveal");
      await restoreIt(page);
      check("... all locked: the roles can be restored", (await study(page)).key, readKey(keyOf(content), "Moisture", "Site"));
    }
    await context.close();
  }
  // Shown, a split says nothing about the file with other columns.
  const open_ = await newContext();
  const page = await go(open_);
  await open(page, asCsv(WIDE, "wide.csv"), { ...CHOICE, Operator: "sample" });
  await splitIt(page, { blind: false });
  await again(page, { "Protein (%)": "reference" });
  check("a split that is not hidden stays with its columns", await study(page).then(({ key, hidden }) => [key, hidden]), [readKey(FILE, "Protein (%)"), false]);
  await open_.close();
});

section("results written with text, and classes with a gap", async () => {
  // One entry below the limit of detection: numbers and text, which hold test results all the same.
  const low = (i) => (i === 4 ? "<0.1" : protein(i));
  const LOW = file({ "Moisture (%)": moisture, "Protein (%)": low, Verdict: (i) => ["pass", "fail"][i % 2], Note: (i) => (i % 9 ? "" : "wet"), Tag: (i) => (i % 9 ? `00${i % 5}` : "none") });
  const context = await newContext();
  const page = await go(context);
  await page.setInputFiles("#spectra-open", asCsv(LOW, "low.csv"));
  await page.waitForSelector("#columns-dialog[open]");
  const shown = await list(page);
  check('results with one "<0.1": proposed as other reference values; text and codes are not', uses(shown), { "Moisture (%)": "reference", "Protein (%)": "other", Verdict: "sample", Note: "sample", Tag: "sample" });
  check("... and results given as text can be named so, as the list asks", ["Protein (%)", "Verdict"].map((name) => shown.lines[name].uses), Array(2).fill(["batches", "classes", "sample", "other", "out"]));
  await page.selectOption('[data-column="Verdict"]', "other");
  await proceed(page);
  await samples(page);
  await page.check("#blind");
  await idle(page);
  const table = await samples(page);
  const held = (header) => table.lines.filter((line) => line[table.headers.indexOf(header)] === "hidden (blind)").length;
  check("... hidden with the test set, in the table and everywhere", [held("Protein (%)"), held("Verdict"), held("Note"), (await allOf(page)).includes(MARK)], [8, 8, 0, false]);
  await page.click("#columns-change");
  await page.waitForSelector("#columns-dialog[open]");
  const later = await list(page);
  check("... then neither can be shown under another use, but classes that repeat", ["Protein (%)", "Verdict"].map((name) => [later.lines[name].uses, later.lines[name].about.startsWith(`${name === "Verdict" ? "text" : "numbers and text"}: hidden (blind).`)]), [[["other", "out"], true], [["classes", "other", "out"], true]]);
  await page.click("#columns-cancel");
  await settled(page);
  await context.close();

  // A class column with one missing entry: no classes, and a note. As the first such file (the table loads then), and once it is there.
  const GAP = file({ "Moisture (%)": moisture, "Protein (%)": protein, Class: (i) => (i === 5 ? "" : site(i)) });
  for (const first of [true, false]) {
    const fresh = await newContext();
    const tab = await go(fresh);
    if (!first) {
      await open(tab, asCsv(WIDE, "wide.csv"), CHOICE);
      await samples(tab);
    }
    const said = await open(tab, asCsv(GAP, "gap.csv"), { "Moisture (%)": "reference" });
    check(`classes with a missing entry, ${first ? "the first file with columns" : "after another file"}: it opens, and says that they are none`, [/^Opened gap\.csv/.test(said), said.includes('The class column "Class" cannot be used: line 7 of column "Class" has no class label.'), /\d/.test((await study(tab)).rmsecv), (await tab.textContent("#code")).includes('"gap.csv"')], [true, true, true, true]);
    const lines = await samples(tab);
    check("... the table has the column, with its gap", cellsOf(lines, "Class"), rows.map((_, i) => (i === 5 ? "–" : site(i))));
    check("... and Colour by, too", (await colours(tab)).choices, ["Moisture", "Protein (%)", "Class"]);
    await colourBy(tab, "Class");
    check("... coloured by it", (await colours(tab)).legends[0], "Class:AarhusOdenseVejleno entry");
    await tab.check("#blind");
    await idle(tab);
    check("... hidden: no test result is left in the page", [(await allOf(tab)).includes(MARK), cellsOf(await samples(tab), "Class").filter((cell) => cell === "hidden (blind)").length], [false, 8]);
    await fresh.close();
  }
  // A fault in the table takes nothing else with it, and leaves nothing of before.
  const broken = await newContext();
  await broken.route("**/samples-card.js", async (route) => route.fulfill({ response: await route.fetch(), body: (await (await route.fetch()).text()).replace("function drawTable() {", "function drawTable() {\n    if (globalThis.brokenTable) throw new Error('made up');") }));
  const tab = await go(broken);
  await open(tab, asCsv(WIDE, "wide.csv"), CHOICE);
  await samples(tab);
  await tab.evaluate(() => (globalThis.brokenTable = true));
  const said = await again(tab, { "Protein (%)": "sample" });
  check("a fault while the table is drawn: the file opens with its model and code, and no old table is left", [/^Opened wide\.csv/.test(said), (await tab.textContent("#code")).includes('samples: ["Protein (%)", '), await tab.evaluate(() => [document.querySelectorAll("#table-samples tr").length, document.getElementById("samples-said").textContent])], [true, true, [0, "The table of the samples could not be drawn: made up."]]);
  errors.splice(0, errors.length, ...errors.filter((text) => text !== "made up")); // (thrown again for whoever looks at the console)
  await broken.close();
});

section("batches whose column holds hidden results", async () => {
  // "Lot" is numbers: the batches here, the reference values of a hidden study in another tab, or before in this one.
  const lot = (i) => (test(i) ? `765.4${10 + (i % 3)}` : (i % 6) + 1);
  const tab = async (context) => {
    const page = await go(context);
    page.setDefaultTimeout(30000);
    return page;
  };
  const cards = async (page) => {
    await page.waitForSelector("#batch-table-panel", { state: "attached" }); // (made by the card of the batches, which loads with the first of them)
    await page.evaluate(() => (document.getElementById("batch-table-panel").open = true));
    await idle(page);
  };
  const LOTS = file({ "Moisture (%)": moisture, Assay: lot, Site: site });
  const PLAIN = file({ "Moisture (%)": moisture, Lot: lot });
  for (const [content, name, column, here, there] of [
    [LOTS, "lots.csv", "Assay", { "Moisture (%)": "reference", Assay: "batches" }, { "Moisture (%)": "other", Assay: "reference" }],
    [PLAIN, "plain.csv", "Lot", undefined, { "Moisture (%)": "other", Lot: "reference" }],
  ]) {
    const context = await newContext();
    const [one, two] = [await tab(context), await tab(context)];
    await open(one, asCsv(content, name), here);
    await cards(one);
    const before = await study(one);
    check(`${name}: "${column}" is the batches here, and nothing is hidden`, (await allOf(one)).includes("765.4"));
    await open(two, asCsv(content, name), here);
    await again(two, there);
    await two.check("#blind");
    await idle(two);
    await one.waitForFunction(() => !document.documentElement.outerHTML.includes("765.4") && !document.body.dataset.busy, null, { timeout: 15000 }).catch(() => {});
    check("... the reference values of a hidden study in another tab: gone from the page, its files and its saved file", (await allOf(one)).includes("765.4"), false);
    const predictions = await exported(one, "predictions");
    check("... the CSV files say so of the test samples, and keep the batches of the others", [predictions.lines.every((line) => line.batch === (line.role === "test" ? "hidden (blind)" : String(lot(Number(line.id.slice(1)) - 1)))), (await exported(one, "batches")).lines.filter((line) => /test/i.test(line.set ?? Object.values(line).join())).length], [true, 1]);
    check("... a saved analysis, which needs every batch, is refused, and why", /^Not saved: .*"(Assay|Lot)", the column in use as the batches, holds test results that are hidden with other columns of this file\./.test(await status(one).then(async () => (await one.click("#analysis-save"), status(one)))) || (await status(one)));
    check("... the model is what it was", await study(one).then(({ rmsecv, rmsep }) => [rmsecv, rmsep]), [before.rmsecv, before.rmsep]);
    await two.click("#reveal");
    await idle(two);
    await one.waitForFunction(() => document.documentElement.outerHTML.includes("765.4"), null, { timeout: 15000 }).catch(() => {});
    check("... shown there: shown here again, and it can be saved", [(await allOf(one)).includes("765.4"), JSON.parse(await save(one)).batches.labels.M4], [true, String(lot(3))]);
    await context.close();
  }
  // In one tab, the file picked again without a question; and the labels in the code, when they were given in the page.
  const context = await newContext();
  const page = await tab(context);
  await open(page, asCsv(PLAIN, "plain.csv"));
  await again(page, { "Moisture (%)": "other", Lot: "reference" });
  await page.check("#blind");
  await idle(page);
  await open(page, asCsv(PLAIN, "plain.csv"));
  await cards(page);
  check("hidden before in this tab: the file opens as ever, hidden, and its test batches are not said", [(await study(page)).key, (await study(page)).hidden, (await allOf(page)).includes("765.4")], [keyOf(PLAIN), true, false]);
  await context.close();
  const given = await newContext();
  const [three, four] = [await tab(given), await tab(given)];
  await open(three, asCsv(LOTS, "lots.csv"), { "Moisture (%)": "reference", Assay: "sample" });
  await three.evaluate(() => globalThis.staged?.go("splits"));
  if (await three.isVisible("#batch-offer")) await three.click("#batch-offer");
  await three.selectOption("#batch-source", "samples");
  await three.waitForSelector("#batch-given");
  await three.selectOption("#batch-given", "Assay");
  await three.click("#batch-apply");
  await three.waitForFunction(() => document.getElementById("batch-source").value === "given");
  await idle(three);
  check("given in the page from that column: the code has the batch of every sample", (await three.textContent("#code")).includes("765.4"));
  await open(four, asCsv(LOTS, "lots.csv"), { "Moisture (%)": "other", Assay: "reference" });
  await four.check("#blind");
  await idle(four);
  await three.waitForFunction(() => !document.getElementById("code").textContent.includes("765.4"), null, { timeout: 15000 }).catch(() => {});
  check("... once hidden, without those of the test samples, and it says so", [(await allOf(three)).includes("765.4"), (await three.textContent("#code")).includes("Those of the test samples are hidden (blind), so test errors by batch differ from the page's.")], [false, true]);
  await given.close();
});

section("a tap at a time, and nothing moves", async () => {
  // The first tap on Columns… while the list loads; a second one opens no second list.
  const slow = await newContext();
  const page = await go(slow);
  await slow.route("**/columns-card.js", async (route) => {
    await new Promise((done) => setTimeout(done, 800));
    await route.continue();
  });
  await open(page, asCsv(file({ "Moisture (%)": moisture, Batch: site }), "clear.csv"));
  await page.evaluate(() => globalThis.staged?.go("data"));
  await page.tap("#columns-change");
  await page.waitForTimeout(150);
  const waiting = await status(page);
  await page.tap("#columns-change");
  await page.waitForSelector("#columns-dialog[open]");
  await page.waitForTimeout(1000);
  check("Columns… tapped twice while its list loads: it says that it reads, and there is one list", [waiting, await page.evaluate(() => document.querySelectorAll("#columns-dialog").length)], ["Reading the columns…", 1]);
  await page.click("#columns-cancel");
  check("... cancelled, it opens again", [await settled(page), await page.tap("#columns-change").then(() => page.waitForSelector("#columns-dialog[open]")).then(Boolean)], ["clear.csv: the columns are used as before. Nothing changed.", true]);
  await slow.close();

  // Colour by: no choice moves the plots or the list, also where the browser does not hold the place itself (Safari).
  for (const [width, height] of [[1024, 768], [768, 1024]]) {
    const context = await newContext({ viewport: { width, height } });
    const tab = await go(context);
    await tab.addStyleTag({ content: "* { overflow-anchor: none !important; }" });
    await open(tab, asCsv(MANY, "many.csv"), MANY_USES);
    await tab.waitForSelector("#colour-by", { state: "attached" });
    for (const stage of inStages ? ["data", "explore"] : ["data"]) {
      const places = [];
      for (const choice of ["", "Operator", "Temperature (°C)", "Site", "Time", ""]) {
        await tab.evaluate((where) => globalThis.staged?.go(where), stage);
        await colourBy(tab, choice);
        places.push(await tab.evaluate(async () => {
          await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 30)));
          return ["colour-by", "chart-spectra", "chart-scores"].map((id) => Math.round(document.getElementById(id).getBoundingClientRect().top + scrollY));
        }));
      }
      check(`${width}x${height}, ${inStages ? `stage ${stage}` : "one page"}: Colour by moves neither the plots nor itself`, places, Array(places.length).fill(places[0]));
    }
    // The table moved sideways: whose line it is stays in view.
    await samples(tab);
    const moved = await tab.evaluate(async () => {
      await globalThis.staged?.go("data");
      const box = document.querySelector("#samples-card .table-scroll");
      box.style.maxWidth = "500px"; // (as with more columns, or on a narrower screen)
      box.scrollLeft = 300;
      await new Promise((done) => requestAnimationFrame(done));
      const left = box.getBoundingClientRect().left;
      const cells = [box.querySelector("th"), box.querySelector("tbody td")];
      const over = cells.map((cell) => { cell.scrollIntoView({ block: "center", inline: "nearest" }); const at = cell.getBoundingClientRect(); return cell.contains(document.elementFromPoint(at.left + 5, at.top + at.height / 2)); });
      return { scrolled: box.scrollLeft > 100, lefts: cells.map((cell) => Math.round(cell.getBoundingClientRect().left - left)), over };
    });
    check("... the column Sample stays in place when the table is moved sideways", moved, { scrolled: true, lefts: [0, 0], over: [true, true] });
    await context.close();
  }
});

// ---------------------------------------------------------------- the Monitoring view
const asJson = (value, name) => ({ name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(value)) });
const monitor = async (context) => {
  const view = await context.newPage();
  view.on("pageerror", (error) => errors.push(error.message));
  view.on("console", (message) => message.type() === "error" && !/ERR_|Failed to load/.test(message.text()) && errors.push(message.text()));
  await view.goto(`${origin}/monitor.html`);
  await view.waitForFunction(() => globalThis.patworksMonitor);
  return view;
};
const rested = (view) => view.waitForFunction(() => !document.body.dataset.busy, null, { timeout: 60000 });
/** Its calibration from a saved analysis and the spectra: what it says of it, and its RMSECV (null: not fitted). */
const calibratedBy = async (view, saved, name, spectra) => {
  await view.selectOption("#cal-source", "analysis");
  await rested(view);
  await view.setInputFiles("#cal-files", spectra);
  await rested(view);
  await view.setInputFiles("#cal-analysis", asJson(saved, name));
  await rested(view);
  return { said: await view.textContent("#cal-text"), rmsecv: await view.evaluate(() => globalThis.patworksMonitor.calibration?.rmsecv ?? null) };
};
/** A sequence with this column as its references, charted: what the view says, and whether it kept them hidden. */
const charted = async (view, spectra, reference) => {
  await view.setInputFiles("#seq-files", spectra);
  await rested(view);
  if (reference) {
    await view.selectOption("#seq-reference", { label: reference });
    await rested(view);
  }
  await view.click("#chart-run");
  await rested(view);
  return view.evaluate(() => {
    const r = globalThis.patworksMonitor.chart;
    return { status: document.getElementById("chart-status").textContent, blind: r?.blind ?? null, by: r?.hiddenBy ?? null, references: r?.withReferences ?? null, gaps: r?.gaps ?? null, text: document.getElementById("chart-text").textContent };
  });
};
/** The code of its panel, run there with these files: what it prints. */
const codeOf = (view, files) =>
  view.evaluate(async (list) => {
    const printed = [];
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    await new AsyncFunction("files", "print", "plot", "table", document.getElementById("chart-code").textContent)(list, (...a) => printed.push(a.join(" ")), { line() {}, scatter() {} }, () => {});
    return printed;
  }, Object.fromEntries(files.map(({ name, buffer }) => [name, buffer.toString()])));
/** All that the view shows and holds, and the files it writes. */
const heldBy = async (view) => {
  const files = await view.evaluate(async () => {
    const [make, press] = [URL.createObjectURL, HTMLAnchorElement.prototype.click];
    const blobs = [];
    URL.createObjectURL = (blob) => (blobs.push(blob), make.call(URL, blob));
    HTMLAnchorElement.prototype.click = () => {};
    for (const id of ["predict-download", "predict-stats-download", "chart-download"]) document.getElementById(id).click();
    [URL.createObjectURL, HTMLAnchorElement.prototype.click] = [make, press];
    return Promise.all(blobs.map((blob) => blob.text()));
  });
  return `${await view.evaluate(() => document.documentElement.outerHTML + JSON.stringify([globalThis.patworksMonitor.chart, globalThis.patworksMonitor.calibration]))}${files.join("")}`;
};

section("in the Monitoring view", async () => {
  const context = await newContext();
  const page = await go(context);
  await open(page, asCsv(WIDE, "wide.csv"), CHOICE);
  const saved = JSON.parse(await save(page));
  const wide = asCsv(WIDE, "wide.csv");
  const view = await monitor(context);
  const first = await calibratedBy(view, saved, "moisture.json", wide);
  check("a saved analysis with columns chosen is a calibration: every saved prediction again", [/Reproduces moisture\.json/.test(first.said) || first.said, first.rmsecv === saved.results.rmsecv], [true, true]);
  check("... and it says what the columns are", first.said.includes('Its columns as in the analysis: "Moisture (%)" holds the reference values, "Operator" the batches. ') || first.said);
  const code = await view.textContent("#chart-code");
  check("its code reads these columns and no other", code.includes('pw.datasets.fromCSV(files["wide.csv"], { name: "wide.csv", response: "Moisture (%)", group: "Operator", ignore: ["Time", "Temperature (°C)", "Protein (%)", "Remark"] })') || code);
  // New spectra: a file with the same columns asks which holds the references.
  await view.setInputFiles("#seq-files", wide);
  await rested(view);
  check("new spectra with several columns: which holds the references is asked", /^Not opened: AMBIGUOUS_REFERENCE: Several columns could hold the references \("Moisture \(%\)", "Protein \(%\)", /.test(await view.textContent("#seq-source")) || (await view.textContent("#seq-source")));
  const run = await charted(view, wide, "Moisture (%)");
  check("... chosen: charted against them, as nothing is hidden", [run.references, run.blind], [true, false]);
  const printed = await codeOf(view, [wide]);
  check("... the code gives the same", [printed[0], /^flagged \d+ of 32/.test(printed.find((line) => line.startsWith("flagged")))], [`RMSECV ${saved.results.rmsecv.toFixed(4)}`, true]);

  check("(shown, the marked results are found in it: the checks below look for them)", [(await charted(view, wide, "Protein (%)")).blind, (await heldBy(view)).includes(MARK)], [false, true]);

  // What the file says of its columns must be there, in its form; and the spectra those it was made from.
  for (const [what, change, wanted] of [
    ["that requires a choice and has none", (f) => delete f.read, "it requires a choice of columns and does not say which"],
    ["that has one and does not require it", (f) => (f.requires = ["batches"]), "it carries a choice of columns but does not list it among what it requires"],
    ["whose choice is in no form", (f) => (f.read.samples = "Time"), "what it says of its columns is not in a form this view reads"],
  ]) {
    const f = structuredClone(saved);
    change(f);
    check(`a file ${what} is refused`, (await calibratedBy(view, f, "changed.json", wide)).said, `Not fitted: changed.json: ${wanted}.`);
  }
  const other = asCsv(file({ "Fat (%)": moisture, Site: site }), "other.csv");
  check("other spectra, without these columns: refused as other spectra", (await calibratedBy(view, saved, "moisture.json", other)).said, "Not fitted: The spectra picked are not the ones moisture.json was made from (wide.csv): their SHA-256 differs.");

  // A column of classes beside the reference values: a regression still, and the classes are not read.
  await again(page, { Operator: "classes" });
  const classed = JSON.parse(await save(page));
  const third = await calibratedBy(view, classed, "classed.json", wide);
  check("a regression in a file with a column of classes", [classed.read.classes, /Reproduces classed\.json/.test(third.said) || third.said], ["Operator", true]);
  await again(page, { Operator: "batches" });

  // The same file with its other column of results: another analysis, whose results are hidden now.
  await again(page, { "Protein (%)": "reference", "Moisture (%)": "other" });
  const protein2 = JSON.parse(await save(page));
  const second = await calibratedBy(view, protein2, "protein.json", wide);
  check("the same file read with other columns: its own numbers", [/Reproduces protein\.json/.test(second.said), second.rmsecv === protein2.results.rmsecv, second.rmsecv === first.rmsecv], [true, true, false]);
  await click(page, "blind");
  check("(the page hides the results of these columns)", (await study(page)).hidden);
  for (const [name, file2] of [["moisture.json", saved], ["protein.json", protein2]]) {
    await calibratedBy(view, file2, name, wide);
    for (const reference of ["Moisture (%)", "Protein (%)"]) {
      const now = await charted(view, wide, reference);
      check(`hidden there: ${name} with new spectra that are its own, ${reference} as the references: they stay hidden`, [now.blind, now.by, now.references], [true, "workbench", false]);
      check("... no test result is in what the view shows, holds and writes", (await heldBy(view)).includes(MARK), false);
    }
    // An order column that may be the results is refused, and said without an entry.
    await view.selectOption("#seq-column", { label: "Protein (%)" });
    await rested(view);
    check("... nor can they order the spectra", [/could be them/.test(await view.textContent("#seq-source")), (await heldBy(view)).includes(MARK)], [true, false]);
  }
  // The results of the test samples in a copy of the file, whose SHA-256 is another one: known by the spectra.
  await calibratedBy(view, saved, "moisture.json", wide);
  const copy = asCsv(WIDE.split("\n").filter((line, i) => i === 0 || line.includes(",test,")).join("\n"), "copy.csv");
  check("a copy of the test spectra: hidden too, whatever column is chosen", (await charted(view, copy, "Protein (%)")).blind);
  check("... no test result in the view", (await heldBy(view)).includes(MARK), false);
  await context.close();
});

section("a saved analysis of hidden results, in the Monitoring view of another browser", async () => {
  // Whether the results were shown here is asked of the study with these columns, not of the file.
  const maker = await newContext();
  const page = await go(maker);
  await open(page, asCsv(WIDE, "wide.csv"), CHOICE);
  await click(page, "blind");
  const saved = JSON.parse(await save(page));
  const PLAIN = file({ "Moisture (%)": moisture, Operator: COLUMNS.Operator, Time: COLUMNS.Time });
  await open(page, asCsv(PLAIN, "plain.csv"), { Operator: "batches", Time: "sample" });
  if (!(await study(page)).hidden) await click(page, "blind");
  const single = JSON.parse(await save(page));
  check("(the second has the file's own key, and says its columns)", [(await study(page)).key, single.requires.includes("column-choice")], [keyOf(PLAIN), true]);
  await maker.close();
  const record = (blind, revealed) => ({ v: 4, schema: 5, name: "wide.csv", generation: 0, version: 1, resetAt: null, audit: true, blind, revealed, blindGen: 1, exposures: [], curation: [] });
  for (const [what, analysis, text, records, wanted] of [
    ["no record: hidden", saved, WIDE, {}, true],
    ["the results of the other column were shown here: hidden all the same", saved, WIDE, { [readKey(FILE, "Protein (%)")]: record(true, true) }, true],
    ["the file's own key has a record, and nothing says of which column: hidden", saved, WIDE, { [FILE]: record(false, false) }, true],
    ["the file's own key is that of the other column: hidden", saved, WIDE, { [FILE]: record(false, false), note: { plain: { response: "Protein (%)", classes: null }, references: ["Protein (%)"] } }, true],
    ["the file's own key is that of this column: shown, as here", saved, WIDE, { [FILE]: record(false, false), note: { plain: { response: "Moisture (%)", classes: null }, references: ["Moisture (%)"] } }, false],
    ["locked here with these columns: shown", saved, WIDE, { [readKey(FILE, "Moisture (%)")]: record(true, true) }, false],
    ["locked here with these columns, hidden with others: hidden", saved, WIDE, { [readKey(FILE, "Moisture (%)")]: record(true, true), [readKey(FILE, "Protein (%)")]: record(true, false) }, true],
    ["one column of numbers, no record: hidden", single, PLAIN, {}, true],
    ["one column of numbers, locked here: shown", single, PLAIN, { [keyOf(PLAIN)]: record(true, true) }, false],
    ["... also for a file of before, which says nothing of columns", { ...single, requires: ["batches"], read: undefined, batches: { ...single.batches, readOptions: undefined } }, file({ "Moisture (%)": moisture, batch: COLUMNS.Operator }), { [keyOf(file({ "Moisture (%)": moisture, batch: COLUMNS.Operator }))]: record(true, true) }, false],
  ]) {
    const context = await newContext();
    const view = await monitor(context);
    const { note, ...logs } = records;
    await view.evaluate(([list, key, columns]) => {
      for (const [name, value] of list) localStorage.setItem(`patworks-online:${name}:logs:v4`, JSON.stringify(value));
      if (columns) localStorage.setItem(`patworks-online:${key}:columns:v1`, JSON.stringify(columns));
    }, [Object.entries(logs), keyOf(text), note ?? null]);
    const spectra = asCsv(text, analysis.study.name);
    const old = analysis.read === undefined;
    const fitted = await calibratedBy(view, old ? { ...analysis, study: { ...analysis.study, sha256: createHash("sha256").update(text).digest("hex") } } : analysis, "blind.json", spectra);
    const now = await charted(view, spectra, old ? null : "Moisture (%)");
    check(what, [fitted.rmsecv !== null || fitted.said, now.blind, now.references], [true, wanted, !wanted]);
    if (wanted && text === WIDE) check("... and Protein (%) as the references too", [(await charted(view, spectra, "Protein (%)")).blind, (await heldBy(view)).includes(MARK)], [true, false]);
    await context.close();
  }
  const broken = await newContext();
  const view = await monitor(broken);
  await broken.route("**/columns-card.js", (route) => route.abort());
  const { said } = await calibratedBy(view, saved, "blind.json", asCsv(WIDE, "wide.csv"));
  check("where the list of columns cannot load: said, with what to do", /^Not fitted: What blind\.json says of the columns of its spectra cannot be used: a part of this view could not be loaded \(.*\)\. Reload the view while online\.$/.test(said) || said);
  await view.selectOption("#cal-source", "spectra");
  await view.setInputFiles("#cal-files", asCsv(WIDE, "wide.csv"));
  await rested(view);
  check("spectra with several columns and no analysis: it says where the columns are chosen", await view.textContent("#cal-text"), "Not opened: AMBIGUOUS_RESPONSE: wide.csv: several columns could be the reference values or the batches. Open it in the workbench, say there what the columns are, press Save analysis, and use that file here (From: a saved analysis).");
  await broken.close();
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
  const view = await monitor(context);
  const { said, rmsecv } = await calibratedBy(view, saved, "lab.json", files);
  check("the Monitoring view reads the files and the table so too, and fills the gap", [/Reproduces lab\.json/.test(said) || said, rmsecv === saved.results.rmsecv, said.includes('"Moisture (%)" holds the reference values, "Batch" the batches. As in the analysis: 1 point without a value')], [true, true, true]);
  const now = await charted(view, files.filter(({ name }) => /^M(4|8|12)\.jdx$/.test(name)), null);
  check("... predicts new files of the instrument, and its code gives the same", [now.status, (await codeOf(view, files))[0]], ["Done in a worker. No EWMA or CUSUM: the sequence has no references; give your set point and process SD to chart the predictions.", `RMSECV ${saved.results.rmsecv.toFixed(4)}`]);
  await view.close();
  await again(page, { "Protein (%)": "reference" });
  const second = await study(page);
  check("Columns…: the gaps are not asked about again; another study of the same files", [second.key.split("~")[0], second.key === first.key, second.rmsecv === first.rmsecv, await page.evaluate(() => /filled/.test(document.getElementById("lede").textContent))], [first.key.split("~")[0], false, false, true]);
  check("... whose code gives the same results", /^Same results/.test(await runCode(page)) || (await page.textContent("#code-status")));
  // Every entry stays with its spectrum: a table in another order, whose rows go by the names of the files; and a file without ids.
  const back = rows.map((_, i) => i).reverse();
  const titled = jdx.map((one, i) => ({ ...one, buffer: Buffer.from(one.buffer.toString().replace(`##TITLE=M${i + 1}`, `##TITLE=Grain ${i + 1}`).replace("?", "0.5")) }));
  const byFile = { name: "back.csv", mimeType: "text/csv", buffer: Buffer.from(["File,role,Moisture (%),Protein (%),Site,Batch", ...back.map((i) => [`M${i + 1}`, test(i) ? "test" : "calibration", y[i], protein(i), site(i), `B${i % 5}`].join(","))].join("\n")) };
  await open(page, [...titled, byFile], { "Moisture (%)": "reference", "Protein (%)": "other", Site: "sample", Batch: "batches" });
  const matched = await samples(page);
  check("a table in another order, by the names of the files: every line has its own entries", [matched.headers, matched.lines.map((cells) => cells.join()).sort()], [["Sample", "Set", "Moisture (%)", "Batch", "Protein (%)", "Site"], rows.map((_, i) => [`Grain ${i + 1}`, test(i) ? "test" : "calibration", y[i], `B${i % 5}`, protein(i), site(i)].join()).sort()]);
  check("... also in the CSV files", (await exported(page, "predictions")).lines.every((line) => { const i = Number(line.id.slice(6)) - 1; return line["Protein (%)"] === String(protein(i)) && line.Site === site(i) && line.batch === `B${i % 5}`; }));
  await open(page, asCsv(WIDE.split("\n").map((line) => line.slice(line.indexOf(",") + 1)).join("\n"), "no-ids.csv"), CHOICE);
  const plain = await samples(page);
  check("a file without ids", [cellsOf(plain, "Protein (%)"), cellsOf(plain, "Set")], [rows.map((_, i) => String(protein(i))), rows.map((_, i) => (test(i) ? "test" : "calibration"))]);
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
    check("... and so are the table and Colour by", [(await samples(page)).lines.length, (await colours(page)).choices.length], [32, 5]);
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

  const half = await newContext();
  const other = await go(half);
  await half.route("**/samples-card.js", (route) => route.abort());
  check("the table cannot load: the file opens all the same", /^Opened wide\.csv/.test(await open(other, asCsv(WIDE, "wide.csv"), CHOICE)) || (await status(other)));
  await other.waitForFunction(() => document.getElementById("samples-card").open);
  check("... where the table would be it says so, with what to do", await other.evaluate(() => [/^The table of the samples and Colour by could not load \(.*\)\. Reload the page while online\.$/.test(document.getElementById("samples-said").textContent) || document.getElementById("samples-said").textContent, document.getElementById("samples-card").open, document.getElementById("samples-card").hidden]), [true, true, false]);
  check("... the columns are in the CSV files, and can be batches", [(await exported(other, "predictions")).header.slice(-4), await other.evaluate(() => [...document.getElementById("batch-source").options].some((option) => option.value === "samples"))], [["batch", "Protein (%)", "Time", "Temperature (°C)"], true]);
  // Closed by the person, it stays closed: it is not opened again after a later fit.
  await other.evaluate(() => (document.getElementById("samples-card").open = false));
  for (const folds of ["4", "5"]) {
    await other.evaluate((value) => { const field = document.getElementById("cv-folds"); field.value = value; field.dispatchEvent(new Event("input", { bubbles: true })); field.dispatchEvent(new Event("change", { bubbles: true })); }, folds);
    await idle(other);
    await other.waitForTimeout(300);
  }
  check("... once: closed, it stays closed after the next fits", await other.evaluate(() => [globalThis.patworksPage.engine().drawn > 2, document.getElementById("samples-card").open]), [true, false]);
  await click(other, "study-beer");
  check("... beer says nothing of it", await other.isVisible("#samples-card"), false);
  await half.close();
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
