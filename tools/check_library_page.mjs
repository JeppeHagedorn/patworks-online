#!/usr/bin/env node
// The Script cell and the Library in the page, by touch, at 1024x768 and
// 768x1024 (wave 11, package w11-drawer):
//   - a script of the person's own is never lost when the page writes another
//     in its place (its settings, an example, the script of a saved analysis):
//     "Put my script back" gives every one back, the last one first, also
//     after a reload, and the browser's undo works beside it;
//   - save(name, text) in a script gives a button and no file until it is
//     pressed; a repaired set of spectra saved so opens in the page with the
//     same numbers;
//   - an example runs on the study, the model and the cross-validation on
//     screen, and on built-in data with the reason where it cannot: every
//     example on every kind of study, in Node, and some in the Script cell.
//     The setup gives no reference value and no class of a test sample;
//   - Show it on the page: every place, in what is on screen, or why it cannot
//     be shown;
//   - after Run what a script says and gives is in sight, also in a low
//     window; what another script gave is not taken for the example's;
//   - the Library's drawer, on an iPad and on a phone: its place, the search
//     over an open keyboard, every entry, hidden results, files that do not
//     come, no network; an example from it to the cell, run there. All of them
//     so, on beer and on beer with classes, takes minutes and is asked for:
//     --only="in the real page" [--entry=<name in PATworks>].
//
//   NODE_PATH=$(npm root -g) node tools/check_library_page.mjs [--browser=webkit] [--view=stages] [--only=<words of a section>] [--skip=<words>] [--screen=<words of a study of "every example">]
//
// Exits non-zero on any failure.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEngine, run as runExample, synthetic } from "./library_engine.mjs";
import { browserName, launchBrowser, servePage } from "./page_browser.mjs";
import { pageFixtures } from "./page_fixtures.mjs";
import { onScreen } from "./page_stages.mjs";
import { applySplitCard, idle } from "./saved_analyses.mjs";

const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice(7) ?? "";
let failures = 0;
const check = (what, actual, wanted = true) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `\n       got ${JSON.stringify(actual)}\n    wanted ${JSON.stringify(wanted)}`}`);
};

const pw = await loadEngine();
const { origin, close } = await servePage();
const browser = await launchBrowser();
const skip = process.argv.find((arg) => arg.startsWith("--skip="))?.slice(7);
const errors = [];
const sections = [];
const section = (name, run, long = false) => sections.push([name, run, long]);
const SIZES = [{ width: 1024, height: 768 }, { width: 768, height: 1024 }];

const newContext = (options = {}) => browser.newContext({ viewport: SIZES[0], hasTouch: true, acceptDownloads: true, serviceWorkers: "block", ...options });
/** A page in `context`, at rest after its first fit. */
const go = async (context, query = "/") => {
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  await page.goto(`${origin}${query}`);
  await started(page);
  return page;
};
const started = async (page) => {
  await page.waitForLoadState("networkidle"); // (a page left while its worker still loads is an error of the page in WebKit)
  await page.waitForFunction(() => globalThis.patworksPage?.engine().worker && globalThis.patworksPage.engine().drawn > 0, null, { timeout: 60000 });
  await idle(page);
};
const script = (page) => page.$eval("#script", (cell) => cell.value);
/** What the line under the cell says of kept scripts, and whether its button is there. (By its own style: WebKit gives an old computed one for what is not on display, as in another stage.) */
const kept = (page) =>
  page.$eval("#script-kept", (line) => (line.hidden ? null : [line.firstElementChild.textContent, line.lastElementChild.style.visibility !== "hidden"]));
const NOT_IN = "Your own script is not in the cell: put it back before you save the analysis if it belongs in it.";
const BACK = "Your script is back in the cell.";
const own = (text) => [`${text}`, true];
const tap = (page, selector) => page.locator(selector).tap();
const back = (page) => tap(page, "#script-kept button");
const put = (page, text) => page.evaluate((example) => globalThis.patworksPage.putScript(example, "The example is in the Script cell. Press Run to run it."), text);

// ---------------------------------------------------------------- the person's own script
section("own script", async () => {
  for (const viewport of SIZES) {
    const at = `${viewport.width}x${viewport.height}`;
    const context = await newContext({ viewport });
    const page = await go(context);
    const settings = await script(page);
    await tap(page, "#script-insert");
    check(`${at}: the page's settings over the page's settings: nothing of the person's to keep`, [await script(page) === settings, await kept(page), await page.textContent("#script-status")], [true, null, "The page's settings are in the script. Press Run to run them."]);
    await page.fill("#script", "print('mine')");
    check(`${at}: a script typed in place of the page's: nothing is said`, await kept(page), null);
    await onScreen(page, "#script-insert");
    const stands = () => page.evaluate(() => [scrollY, document.getElementById("script-insert").getBoundingClientRect().top]);
    const stood = await stands();
    await tap(page, "#script-insert");
    check(`${at}: the settings take its place; it is kept, and nothing above it moves`, [await script(page) === settings, await kept(page), await stands()], [true, own(NOT_IN), stood]);
    check(`${at}: the keyboard is not in the text (a tablet would open its own over the page)`, await page.evaluate(() => [document.activeElement.id === "script", document.getElementById("script").inputMode]), [false, ""]);
    const button = await page.locator("#script-kept button").boundingBox();
    check(`${at}: its button is 44 px high, and the page no wider than the window`, [button.height >= 44, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)], [true, true]);

    // An example, changed, is the person's own; a second example; then back twice.
    await put(page, "print('example 1')");
    check(`${at}: an example over the settings: still the one script kept`, [await kept(page), await page.textContent("#script-status")], [own(NOT_IN), "The example is in the Script cell. Press Run to run it."]);
    await page.fill("#script", "print('example 1, changed')");
    check(`${at}: the changed example is their own`, await kept(page), own("Another script of your own is kept."));
    await put(page, "print('example 2')");
    check(`${at}: a second example: both are kept`, await kept(page), own(`${NOT_IN} (2 are kept.)`));
    await back(page);
    check(`${at}: back: the changed example`, [await script(page), await kept(page)], ["print('example 1, changed')", own("Another script of your own is kept.")]);
    await back(page);
    check(`${at}: back again: the first script; the example is not lost for it`, [await script(page), await kept(page)], ["print('mine')", own("Another script of your own is kept.")]);

    // After a reload of the tab the same is there.
    await tap(page, "#script-insert");
    await page.reload();
    await started(page);
    check(`${at}: after a reload the settings are in the cell and both scripts are kept`, [await script(page) === settings, await kept(page)], [true, own(`${NOT_IN} (2 are kept.)`)]);
    await back(page);
    await tap(page, "#script-insert");
    await back(page);
    check(`${at}: ... and come back`, await script(page), "print('mine')");
    await context.close();
  }
});

section("the last one back", async () => {
  const context = await newContext();
  const page = await go(context);
  await page.fill("#script", "print('mine')");
  await put(page, "print('example')");
  await onScreen(page, "#script-kept");
  const places = () => page.evaluate(() => ["script-files", "script-status"].map((id) => scrollY + document.getElementById(id).getBoundingClientRect().top));
  const stood = await places();
  await back(page);
  check("back: the script, a word, no button, the keyboard on Run", [await script(page), await kept(page), await page.evaluate(() => document.activeElement.id)], ["print('mine')", [BACK, false], "script-run"]);
  check("... and what stands below has not moved (a second tap)", await places(), stood);

  // Undo and redo of the browser, beside the button.
  const undo = (how) => page.evaluate((command) => (document.getElementById("script").focus(), document.execCommand(command)), how);
  await undo("undo");
  check("undo brings the example again, and the script stays kept", [await script(page), await kept(page)], ["print('example')", own(NOT_IN)]);
  await undo("undo");
  check("undo once more brings the script, which is not kept twice", [await script(page), await kept(page)], ["print('mine')", [BACK, false]]);
  await undo("redo");
  check("redo: the example, and the script is kept", [await script(page), await kept(page)], ["print('example')", own(NOT_IN)]);
  await back(page);

  // A visit later: the browser stored the text in the cell, and knows whose it is.
  const later = await go(context);
  check("a new tab: the script is there; nothing else is kept", [await script(later), await kept(later)], ["print('mine')", null]);
  await tap(later, "#script-insert");
  const third = await go(context);
  await tap(third, "#script-insert");
  check("a new tab with the page's settings in the cell: they are not taken for the person's", await kept(third), null);
  await context.close();
});

section("a saved analysis", async () => {
  const context = await newContext();
  const page = await go(context);
  await page.fill("#script", "print('in the file')");
  const [download] = await Promise.all([page.waitForEvent("download"), tap(page, "#analysis-save")]);
  const saved = JSON.parse(readFileSync(await download.path(), "utf8"));
  check("the file holds the script in the cell and nothing of those kept", [saved.script, JSON.stringify(saved).includes("own-scripts")], ["print('in the file')", false]);
  await page.fill("#script", "print('newer')");
  const open = async (file) => {
    await page.setInputFiles("#analysis-open", { name: "a.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
    await page.waitForFunction(() => /a\.json/.test(document.getElementById("file-status").textContent) && !document.body.dataset.busy, null, { timeout: 60000 });
    await idle(page);
    const said = await page.textContent("#file-status");
    await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
    return said;
  };
  const refused = await open({ ...saved, script: "print('of a refused file')", settings: { ...saved.settings, preprocess: "peak(300)" } });
  check("a file that is refused leaves the script as it was", [/so nothing was changed\.$/.test(refused), await script(page), await kept(page)], [true, "print('newer')", null]);
  await open(saved);
  check("the script of an opened file takes the place of one's own, which is kept", [await script(page), await kept(page)], ["print('in the file')", own("Another script of your own is kept.")]);
  await tap(page, "#script-insert");
  await back(page);
  check("the script of the file counts as one's own", await script(page), "print('in the file')");
  await context.close();
});

// ---------------------------------------------------------------- files from a script
/** Run the text in the cell: what the status says when it ends. */
const run = async (page, text, ms = 30000) => {
  await page.fill("#script", text);
  await tap(page, "#script-run");
  await page.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: ms });
  return page.textContent("#script-status");
};
const offered = (page) => page.locator("#script-output > button").allTextContents();
const printed = (page) => page.locator("#script-output pre").allTextContents();
const REPAIR = `// Spikes in three spectra, found and replaced; the repaired set as a file.
const pw = await import("./patworks.js");
await pw.load();
const beer = await pw.datasets.load("beer");
const X = beer.X.slice();
for (const [row, column] of [[0, 300], [7, 512], [45, 100]]) X[row * beer.cols + column] += 2;
const { dataset, replaced } = await pw.hampelDespike(new pw.Dataset({ ...beer, X }), { window: 7, threshold: 3, minDeviation: 0.5 });
print(replaced.map((point) => point.id + " " + point.column).join(", "));
save("repaired.csv", pw.datasets.toCSV(dataset));
save("values.json", JSON.stringify({ ids: dataset.ids, roles: dataset.roles, X: Array.from(dataset.X), y: Array.from(dataset.y) }));`;

section("save()", async () => {
  for (const viewport of SIZES) {
    const at = `${viewport.width}x${viewport.height}`;
    const context = await newContext({ viewport });
    const page = await go(context);
    const downloads = [];
    page.on("download", (download) => downloads.push(download));
    check(`${at}: a script that saves two files runs`, [/^Done/.test(await run(page, REPAIR)), await printed(page)], [true, ["C1 300, C8 512, T6 100"]]);
    const buttons = await offered(page);
    check(`${at}: ... and shows a button for each, with its size`, [buttons.length, /^Save repaired\.csv \(\d+(\.\d MB| kB)\)$/.test(buttons[0]), /^Save values\.json \(\d+(\.\d MB| kB)\)$/.test(buttons[1])], [2, true, true]);
    check(`${at}: ... 44 px high, on a page no wider than the window`, [(await page.locator("#script-output > button").first().boundingBox()).height >= 44, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)], [true, true]);
    await page.waitForTimeout(300);
    check(`${at}: no file comes without a press`, downloads.length, 0);
    const files = {};
    for (const k of [0, 1]) {
      const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#script-output > button").nth(k).tap()]);
      files[download.suggestedFilename()] = readFileSync(await download.path(), "utf8");
    }
    check(`${at}: a press on each saves that file, and says where it goes`, [Object.keys(files), /^values\.json offered\. On an iPad, Safari asks/.test(await page.textContent("#script-status"))], [["repaired.csv", "values.json"], true]);

    // The file, opened: the spectra and the model of the repaired set.
    const values = JSON.parse(files["values.json"]);
    const repaired = pw.datasets.fromCSV(files["repaired.csv"], { name: "repaired.csv" });
    check(`${at}: the CSV holds the repaired numbers to the last bit`, JSON.stringify({ ids: repaired.ids, roles: repaired.roles, X: Array.from(repaired.X), y: Array.from(repaired.y) }) === JSON.stringify(values));
    await page.setInputFiles("#spectra-open", { name: "repaired.csv", mimeType: "text/csv", buffer: Buffer.from(files["repaired.csv"]) });
    await page.waitForFunction(() => /^Opened repaired\.csv/.test(document.getElementById("file-status").textContent) && !document.body.dataset.busy, null, { timeout: 60000 });
    await idle(page);
    const { rmsecv, lv, from, to } = await page.evaluate(() => ({ ...globalThis.patworksPage.numbers(), ...globalThis.patworksPage.state(), lv: globalThis.patworksPage.numbers().lv }));
    const cal = repaired.window(from, to).role("calibration");
    const { rmse } = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: lv })), cal, { method: "venetian", folds: 5, blockSize: 1 });
    check(`${at}: ... and opens in the page with the same numbers`, [await page.evaluate(() => globalThis.patworksPage.numbers().ids.length), Math.abs(rmsecv - rmse) < 1e-12], [values.ids.length, true]);
    check(`${at}: the other study has no button of it left`, await offered(page), []);
    await context.close();
  }
});

section("the limits of save()", async () => {
  const context = await newContext();
  const page = await go(context);
  await run(page, `save("a.txt", "one"); save("a.txt", "two, longer"); save("../b/æ\u202e.html", "<b>x</b>"); save("", "z"); for (let i = 0; i < 250; i++) print(i);`);
  check("a name twice is one file; names are cleaned; more outputs than are shown take no button away", await offered(page), ["Save a.txt (1 kB)", "Save _b_æ.html (1 kB)", "Save script.txt (1 kB)"]);
  const [second] = await Promise.all([page.waitForEvent("download"), page.locator("#script-output > button").first().tap()]);
  check("... with the text given last", readFileSync(await second.path(), "utf8"), "two, longer");
  check("... and nothing of it is read as HTML", await page.locator("#script-output b").count(), 0);
  check("the next run takes the buttons away", [/^Done/.test(await run(page, "print(1)")), await offered(page)], [true, []]);
  await run(page, `const part = "x".repeat(30e6); save("one.txt", part); save("two.txt", part); save("one.txt", part + "x"); print("on");`, 60000);
  check("over 50 MB in all: the file is named and not kept, the script goes on", [await offered(page), await printed(page)], [["Save one.txt (30.0 MB)"], ["two.txt is not kept: scripts can give at most 50 MB of files.", "on"]]);
  await run(page, `save("x.csv", new Uint8Array(3))`);
  check("bytes, or a dataset, are refused with what gives text", [await offered(page), (await printed(page))[0].replace(/ \(line 1\)$/, "")], [[], "TypeError: save(name, text) takes text, such as pw.datasets.toCSV(dataset) or JSON.stringify(value) gives, or a report that pw.report makes."]);
  await run(page, `for (let i = 0; i < 100000; i++) save("same.txt", String(i));`);
  check("an endless loop of files does not flood the page", [await offered(page), (await printed(page))[0]], [["Save same.txt (1 kB)"], "same.txt is not kept: only the first 200 files of a run are. The one saved before under this name stays."]);
  check("an older script with a save of its own still runs", [/^Done/.test(await run(page, `const save = (v) => v + 1; print(save(1));`)), await printed(page)], [true, ["2"]]);
  // While the test set is hidden, results of a script go with the rest of its output.
  await run(page, `save("results.txt", "secret")`);
  await page.evaluate(() => document.getElementById("blind").click());
  await idle(page);
  check("blind mode takes the buttons away with the output", await offered(page), []);
  await context.close();
});

// ---------------------------------------------------------------- examples on what is on screen
const LIBRARY = fileURLToPath(new URL("../docs/library/", import.meta.url));
const read = (name) => JSON.parse(readFileSync(new URL(`../web/${name}`, import.meta.url), "utf8"));
/** What the example of an entry must print on every study: the <!-- expect --> lines of its text. */
const expected = new Map(readdirSync(LIBRARY).filter((file) => file.endsWith(".md")).flatMap((file) => readFileSync(join(LIBRARY, file), "utf8").split(/^## /m).slice(1)).map((text) => [text.split("\n", 1)[0].trim(), [...text.matchAll(/^<!-- expect: (.*) -->$/gm)].map(([, pattern]) => new RegExp(pattern))]));
/** The entries with an example, each as the drawer has it: its parts of both files in one. */
const entries = () => {
  const { e: more } = read("library-data.json");
  return read("library-list.json").e.map((entry) => ({ ...entry, ...more[entry.n] })).filter((entry) => entry.c);
};
const setup = (page, entry) => page.evaluate((e) => globalThis.patworksPage.exampleSetup(e), entry);
/** The names of the setup that a script gives its example. */
const MINE = { n: "Setup", t: "What an example is given", need: "nothing", m: "crossValidate" };
/** Run a script of the page here: its two first lines of code are what Node has already done. */
const inNode = async (code, files = {}) => {
  const body = code.replace('const pw = await import("./patworks.js");\nawait pw.load();\n', "");
  if (body === code) throw new Error("the script does not begin as the page's do");
  const done = { error: null, text: "", saved: [] };
  const lines = [];
  const nothing = Object.assign(() => {}, { line() {}, scatter() {} });
  try {
    // (The engine as its own argument, and `files` as the Script cell gives them.)
    await new (Object.getPrototypeOf(async () => {}).constructor)("pw", "files", "print", "table", "plot", "save", `"use strict";\n${body}`)(engine, files, (...parts) => void lines.push(parts.join(" ")), () => {}, nothing, () => {});
  } catch (error) {
    done.error = error;
  }
  return { ...done, text: lines.join("\n") };
};
const beerFile = () => readFileSync(new URL("../web/data/beer.json", import.meta.url), "utf8");
const engine = { ...pw, datasets: { ...pw.datasets, load: async () => pw.Dataset.fromStudy(JSON.parse(beerFile())) } };
const made = (options) => pw.datasets.toCSV(synthetic(pw, options));
const withoutReferences = (options) => {
  const study = synthetic(pw, options);
  return [["id", "role", "class", ...study.axis], ...study.ids.map((id, i) => [id, study.roles[i], study.classes[i], ...study.X.subarray(i * study.cols, (i + 1) * study.cols)])].map((row) => row.join(",")).join("\n");
};
const gaps = () => {
  const study = synthetic(pw, { rows: 30, batches: 5, test: 4, falling: false });
  const X = study.X.slice();
  for (const at of [5, 90, 611]) X[at] = NaN;
  return pw.datasets.toCSV(new pw.Dataset({ ...study, X }));
};
const open = async (page, files) => {
  await page.setInputFiles("#spectra-open", files.map(({ name, buffer }) => ({ name, mimeType: "application/octet-stream", buffer })));
  await page.waitForFunction(() => document.querySelector("#ask[open]") || document.getElementById("file-status").textContent.startsWith("Opened "), null, { timeout: 60000 });
  if (await page.isVisible("#ask[open] #ask-yes")) await page.click("#ask-yes");
  await page.waitForFunction(() => document.getElementById("file-status").textContent.startsWith("Opened "), null, { timeout: 60000 });
  await idle(page);
};
const openRecipe = async (page, steps, { name = "recipe.json", study = pw.Dataset.fromStudy(JSON.parse(beerFile())), window = [1100, 1328] } = {}) => {
  const recipe = pw.recipe({ study, window, template: pw.pipeline(...steps), validation: { method: "venetian", folds: 5, blockSize: 1 } });
  delete recipe.study.sha256;
  await page.setInputFiles("#recipe-open", { name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(recipe)) });
  await page.waitForFunction((file) => document.getElementById("file-status").textContent.includes(file) && !document.body.dataset.busy, name, { timeout: 60000 });
  await idle(page);
};
const exclude = async (page, id) => {
  await page.evaluate(() => { for (const part of document.querySelectorAll("details")) part.open = true; });
  await page.selectOption("#exclude-id", id);
  await tap(page, "#exclude-id-button");
  await idle(page);
};

/** What is on screen: how to get there, and the needs of which the setup must say that it lacks them. */
const SCREENS = {
  "beer as the page opens": { lacks: ["classes", "batches"] },
  "beer, PCR, random folds, blind": { query: "/?from=1100&to=1328&model=pcr&cv=kfold&folds=4&lv=3&blind=1", lacks: ["classes", "batches"] },
  "beer, leave-one-out, a window, two samples and a range excluded": {
    query: "/?cv=loo&from=1100&to=1328",
    act: async (page) => {
      await exclude(page, "C7");
      await exclude(page, "C12");
      await page.fill("#range-from", "1200");
      await page.fill("#range-to", "1220");
      await tap(page, "#exclude-range-button");
      await idle(page);
    },
    lacks: ["classes", "batches"],
  },
  "beer, PLS-DA with cut points, blind": { query: "/?from=1100&to=1328&model=plsda&classes=cut:10.6,11.5&blind=1", lacks: ["batches"], classes: true },
  "beer, LS-SVM of a recipe": { act: (page) => openRecipe(page, [pw.snv(), pw.lssvm()]), lacks: ["classes", "batches"] },
  "batches kept whole, with a test set": { file: () => made({ rows: 30, batches: 6, test: 5 }), whole: true, lacks: ["classes"] },
  "classes of a file, with a test set": { file: () => made({ rows: 30, cols: 60, classes: 3, test: 9, falling: false }), lacks: ["batches", "no negative values"] },
  "classes of a file without reference values": { file: () => withoutReferences({ rows: 30, classes: 3, test: 9, falling: false }), lacks: ["response", "batches", "no negative values"], classes: true },
  "gaps, filled by the page": { file: gaps, whole: true, lacks: ["classes"] },
  "gaps, filled by the recipe": { file: gaps, act: (page) => openRecipe(page, [pw.fittedImputerStep({ strategy: "mean" }), pw.snv(), pw.pls({ components: 3, scale: false })], { window: [1000, 1780] }), whole: true, lacks: ["classes"], filled: true },
  "negative values, no test set": { file: () => made({ batches: 4, negative: true, seed: 7 }), whole: true, lacks: ["classes", "new spectra", "no negative values"] },
  "a split made in the page, blind": { file: () => made({ rows: 40 }), act: async (page) => {
      if (!(await page.isVisible("#split-card"))) await tap(page, "#split-toggle");
      await tap(page, "#split-preview");
      await applySplitCard(page, { blind: true });
    }, lacks: ["classes", "batches"] },
  "instrument files with a table": { file: () => pageFixtures().spc, whole: true, lacks: ["classes"] },
  "few samples": { file: () => made({ rows: 6, cols: 12, test: 2 }), lacks: ["classes", "batches"] },
};

/** Put an entry's example in the Script cell and run it there. */
const inCell = async (page, entry) => {
  const { code, own: mine, why } = await setup(page, entry);
  await put(page, code);
  await tap(page, "#script-run");
  await page.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 60000 });
  return { code, mine, why, status: await page.textContent("#script-status"), text: (await printed(page)).join("\n") };
};
/** One of each kind: model and folds on screen, batches, new spectra, classes, a file saved, data of its own, no negative values. */
const IN_CELL = ["writePairedModelReport", "exportModel", "removeCosmicRays", "PQN", "SIMCA", "GroupCenter", "challengeModel", "EPO", "SNIPBaseline", "kernelTwoSampleTest"];

section("an example in the Script cell", async () => {
  const all = entries();
  const some = all.filter(({ n }) => IN_CELL.includes(n));
  check("the entries tried are there", some.length === IN_CELL.length);
  const context = await newContext({ viewport: SIZES[1] });
  const page = await go(context, "/?from=1100&to=1328");

  // The text of a script: what it is, what it runs on, and names of its own.
  const { code } = await setup(page, { n: "Name", t: "A title", need: "response", m: "crossValidate", c: "const beer = 1, data = 2, test = 3, calibration = 4;\nprint(cal.rows, template.steps.length, folds.method, beer + data + test + calibration);\n" });
  check("an example on the beer page reads as written", code, [
    "// PATworks Library: A title (Name).",
    "// Runs on the study and the model on screen.",
    'const pw = await import("./patworks.js");',
    "await pw.load();",
    "const { cal, template, folds } = await (async () => {",
    '  const data = (await pw.datasets.load("beer")).window(1100, 1328);',
    '  const cal = data.role("calibration");',
    "  const template = pw.pipeline(pw.snv(), pw.pls({ components: 5, scale: false })); // the model on screen",
    '  const folds = { method: "venetian", folds: 5, blockSize: 1 }; // the cross-validation on screen',
    "  return { cal, template, folds };",
    "})();",
    "",
    "const beer = 1, data = 2, test = 3, calibration = 4;",
    "print(cal.rows, template.steps.length, folds.method, beer + data + test + calibration);",
    "",
  ].join("\n").replace("components: 5", `components: ${await page.evaluate(() => globalThis.patworksPage.numbers().lv)}`));
  await put(page, code);
  await tap(page, "#script-run");
  await page.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent));
  check("... and runs in the cell, whatever names it uses", await printed(page), ["40 2 venetian 10"]);

  // Through the drawer. (All of them: "in the real page".)
  const classed = await go(context, ON["beer with classes"]);
  for (const [on, screen] of [["beer", page], ["beer with classes", classed]]) {
    for (const entry of some) {
      const ran = await byHand(screen, entry);
      check(`${on}: ${entry.n} runs in the cell`, [/^Done/.test(ran.status), expected.get(entry.n).filter((pattern) => !pattern.test(ran.text)).map(String)], [true, []]);
    }
  }
  // Built-in data, with the reason.
  const classes = await inCell(page, { n: "x", t: "x", need: "classes", c: "print(cal.rows, [...new Set(cal.classes)].sort().join());" });
  check("a study without classes: built-in data, and the script says why", [classes.mine, classes.why, classes.code.split("\n")[1], classes.text], [false, "The study on screen has no classes. The example runs on the built-in beer data in three classes of extract.", `// ${classes.why}`, "40 high,low,medium"]);
  const batches = await inCell(page, { n: "x", t: "x", need: "batches, response", c: "print(cal.rows, new Set(cal.groups).size, whole, JSON.stringify(folds), fresh.rows);" });
  check("a study without batches: beer with made-up ones, and it says so", [batches.mine, batches.why, batches.text], [false, "The study on screen has no two batches in use. The example runs on the built-in beer data with five made-up batches.", '40 5 true {"method":"groups"} 20']);

  // A model that the example does not take.
  const pcr = await context.newPage();
  await pcr.goto(`${origin}/?from=1100&to=1328&model=pcr&lv=3`);
  await started(pcr);
  const takes = await inCell(pcr, { n: "x", t: "x", need: "response", m: ["pls1"], c: "print(template.steps.map((step) => step.op).join(), template.steps.at(-1).components);" });
  check("PCR on screen for an example that takes PLS alone: PLS, with the reason in the script", [takes.text, takes.why, takes.code.split("\n")[1], /the model on screen$/m.test(takes.code)], ["snv,pls1 3", "This method does not take the model on screen (PCR): it gets SNV and PLS with 3 components.", "// Runs on the study on screen, but not with its model. This method does not take the model on screen (PCR): it gets SNV and PLS with 3 components.", false]);
  // With a range excluded: the setup speaks of the model on screen only where the example has it.
  await pcr.evaluate(() => { for (const part of document.querySelectorAll("details")) part.open = true; });
  await pcr.fill("#range-from", "1200");
  await pcr.fill("#range-to", "1220");
  await tap(pcr, "#exclude-range-button");
  await idle(pcr);
  const leaves = async (m) => (await setup(pcr, { n: "x", t: "x", need: "response", m, c: "print(template.steps.length);" })).code.split("\n").filter((line) => /^ .*(excluded regions|on screen)/.test(line)).map((line) => line.trim().replace(/^const template = .*; /, ""));
  check("a range is excluded: the script says that the model leaves it out, of the one it has", [await leaves(["pcr"]), await leaves(["pls1"])], [["// (The excluded regions are still in cal: the model on screen leaves them out itself.)", "// the model on screen"], ["// (The excluded regions are still in cal: the model leaves them out itself.)", "// not the model on screen: see above"]]);
  // The permutation test with PLS-DA on screen: neither the head of the script, nor the example, nor the entry says that it is of that model.
  const permutation = all.find(({ n }) => n === "permutationTest");
  const NOT = /^The example needs a model that predicts a number \(on screen: PLS-DA\): it gets SNV and PLS with \d components?\.$/;
  const other = await setup(classed, permutation);
  await openDrawer(classed);
  await toEntry(classed, permutation);
  const note = await classed.locator("#library .note").allTextContents();
  await classed.keyboard.press("Escape");
  check("PLS-DA on screen for an example that takes models of numbers: the second line of the script and the entry say that it gets another", [NOT.test(other.why), other.own, other.code.split("\n")[1] === `// Runs on the study on screen, but not with its model. ${other.why}`, note.includes(other.why), /model on screen/.test(permutation.c)], [true, true, true, true, false]);
  const same = await setup(page, permutation);
  check("... and with a model that it takes they say nothing of it", [same.why, same.code.split("\n")[1]], ["", "// Runs on the study and the model on screen."]);

  // While the test set is hidden, or open: no reference value of a test sample is in what an example is given.
  const blind = await context.newPage();
  await blind.goto(`${origin}/?from=1100&to=1328&blind=1`);
  await started(blind);
  const told = JSON.parse(beerFile());
  const beer = pw.Dataset.fromStudy(told);
  const secret = beer.role("test").y;
  const reached = await inCell(blind, { n: "x", t: "x", need: "new spectra", c: "print(typeof data, typeof testRows, JSON.stringify({ cal, fresh }, (key, value) => (key === 'X' ? undefined : ArrayBuffer.isView(value) ? Array.from(value) : value)));" });
  const calY = new Set(beer.role("calibration").y);
  check("blind: an example gets the test spectra without a trace of their reference values", [/^undefined undefined /.test(reached.text), JSON.parse(reached.text.slice(20)).fresh.y.every((v) => v === null), Array.from(secret).filter((v) => !calY.has(v) && new RegExp(`[:,\\[]${String(v).replace(".", "\\.")}[,\\]}]`).test(reached.text)).length, Array.from(secret).filter((v) => !calY.has(v)).length > 5], [true, true, 0, true]);
  check("... and running it is in the log, as any script", await blind.evaluate(() => JSON.stringify(globalThis.patworksPage.state().exposures.at(-1)).includes("script")), true);
  await context.close();

  // Before the first model there is nothing on screen to run on.
  const { exampleSetup } = await import("../web/example-setup.js");
  const none = exampleSetup({ n: "x", t: "x\n*/ break", need: "nothing", c: "print(cal.rows);" }, null);
  check("without a model on screen: built-in data, and a title stays on its line", [none.why, none.code.split("\n")[0], (await inNode(none.code)).text], ["No model is on screen. The example runs on the built-in beer data.", "// PATworks Library: x */ break (x).", "40"]);
});

// ---------------------------------------------------------------- the drawer
/** The drawer, opened by touch, at rest. */
const openDrawer = async (page, by = "#open-library") => {
  await tap(page, by);
  await page.waitForSelector("#library[open]");
  await page.waitForFunction(() => document.querySelector("#library .item") && !document.querySelector("[aria-busy=true]#open-library"));
};
const drawer = (page) => page.locator("#library");
const shownRows = (page) => page.locator("#library .item:visible b").allTextContents();
const look = (page, words) => page.fill("#library input", words);
/** Open an entry the way a person finds it: by its name in PATworks. */
const toEntry = async (page, entry) => {
  if (await page.locator("#library .view").nth(1).isVisible()) await drawer(page).getByRole("button", { name: "Back to the list" }).tap();
  await look(page, entry.n.replaceAll("+", " "));
  await page.locator("#library .item", { has: page.locator("b", { hasText: new RegExp(`^${entry.t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }) }).first().tap();
  await page.waitForFunction((title) => document.querySelector("#library h2")?.textContent === title && !document.querySelector("#library .hint"), entry.t);
};
const everyEntry = () => {
  const { e: more } = read("library-data.json");
  return read("library-list.json").e.map((entry) => ({ ...entry, ...more[entry.n] }));
};
/** What of the drawer is wrong where it stands: wider than it is, or a target smaller than 44 px. */
const drawerFaults = (page) =>
  page.evaluate(() => {
    const box = document.getElementById("library");
    const faults = [];
    const { left, right, width, height } = box.getBoundingClientRect();
    if (innerWidth - right || width !== Math.min(440, innerWidth) || height !== innerHeight || left < 0) faults.push(`it stands at ${left} to ${right}, ${height} high`);
    if (document.documentElement.scrollWidth > innerWidth) faults.push("the page is wider than the window");
    for (const part of box.querySelectorAll(".body, .top, .foot, pre, .rows, dl")) if (part.scrollWidth > part.clientWidth + 1 && part.checkVisibility()) faults.push(`${part.className || part.localName} is ${part.scrollWidth} wide in ${part.clientWidth}`);
    for (const part of box.querySelectorAll("a, button, summary, input")) {
      const its = part.getBoundingClientRect();
      if (part.checkVisibility() && (its.height < 44 || its.width < 44)) faults.push(`${part.textContent || part.localName}: ${its.width} x ${its.height}`);
    }
    return faults;
  });

section("the drawer", async () => {
  for (const viewport of [...SIZES, { width: 390, height: 844 }]) {
    const at = `${viewport.width}x${viewport.height}`;
    const context = await newContext({ viewport });
    const asked = [];
    context.on("request", (request) => asked.push(new URL(request.url()).pathname.slice(1)));
    const page = await go(context);
    check(`${at}: nothing of the Library is loaded with the page`, asked.filter((path) => /library|example-setup/.test(path)), []);
    const header = await page.evaluate(() => {
      const [button, bar] = [document.getElementById("open-library"), document.querySelector(".masthead")];
      const [its, height] = [button.getBoundingClientRect(), bar.offsetHeight];
      button.style.display = "none";
      const without = bar.offsetHeight;
      button.style.display = "";
      const over = [...bar.querySelectorAll("a, button, label")].filter((other) => other !== button && other.checkVisibility()).filter((other) => {
        const { left, right, top, bottom } = other.getBoundingClientRect();
        return left < its.right && right > its.left && top < its.bottom && bottom > its.top;
      });
      return [its.width >= 44 && its.height >= 44, height - without, over.map((other) => other.textContent), its.right <= innerWidth];
    });
    check(`${at}: its button is 44 px, over no other, and the header is no higher for it`, header, [true, 0, [], true]);

    const stood = await page.evaluate(() => [scrollX, scrollY]);
    await openDrawer(page);
    check(`${at}: it opens at the right edge, over the whole height; every target is 44 px`, await drawerFaults(page), []);
    check(`${at}: the page behind it has not moved, and the keyboard of a tablet does not open`, [await page.evaluate(() => [scrollX, scrollY]), await page.evaluate(() => document.activeElement.localName)], [stood, "dialog"]);
    check(`${at}: the field is 16 px (Safari enlarges the page for less) and says what it is`, await page.$eval("#library input", (field) => [getComputedStyle(field).fontSize, Boolean(field.getAttribute("aria-label")), field.readOnly]), ["16px", true, false]);
    const all = everyEntry();
    check(`${at}: every method is in the list`, [(await shownRows(page)).length, await page.textContent("#library .count")], [all.length, `${all.length} methods`]);

    // Search, a stage, and both.
    await look(page, "snv");
    check(`${at}: "snv" finds SNV first`, (await shownRows(page))[0], all.find(({ n }) => n === "SNV").t);
    await look(page, "calibration transfer");
    const everywhere = (await shownRows(page)).length;
    await drawer(page).getByRole("button", { name: "Explore", exact: true }).tap();
    check(`${at}: a search that finds nothing in the chosen stage says where it does`, await page.textContent("#library .count"), `Nothing found for “calibration transfer” in Explore, but ${everywhere} methods in other stages.`);
    await drawer(page).getByRole("button", { name: "Show them" }).tap();
    check(`${at}: ... and shows them`, (await shownRows(page)).length, everywhere);
    await look(page, "");
    await drawer(page).getByRole("button", { name: "Studies", exact: true }).tap();
    check(`${at}: a stage shows its methods`, [(await shownRows(page)).length, await page.$$eval("#library [aria-pressed=true]", (chips) => chips.map((chip) => chip.textContent))], [all.filter(({ s }) => s === "studies").length, ["Studies"]]);
    await drawer(page).getByRole("button", { name: "All", exact: true }).tap();
    await look(page, "savitzki golay");
    check(`${at}: one wrong letter: what is close to it, and that it is not the same`, [(await page.textContent("#library .count")).startsWith("Nothing found for “savitzki golay” as it is written. Close to it: "), (await shownRows(page)).length > 0], [true, true]);
    await look(page, "savitzky golay xqzw");
    check(`${at}: a word that no entry has does not empty the list: what has the most of the words, and that it is not all of them`, [await page.textContent("#library .count"), (await shownRows(page))[0]], ["No method has every word of “savitzky golay xqzw”. These have some of them:", all.find(({ n }) => n === "SavGol").t]);
    await drawer(page).getByRole("button", { name: "Studies", exact: true }).tap();
    check(`${at}: ... also of a stage that has none`, [/^Nothing found for “savitzky golay xqzw” in Studies, but \d+ methods in other stages\.$/.test(await page.textContent("#library .count")), await drawer(page).getByRole("button", { name: "Show them" }).count()], [true, 1]);
    await drawer(page).getByRole("button", { name: "All", exact: true }).tap();
    await look(page, "vip scores");
    check(`${at}: few with every word: the others come after them, under a line of their own`, [await page.$eval("#library .rows", (rows) => [rows.children[0].name, [...rows.children].filter((row) => row.localName === "p").map((row) => row.textContent)]), (await shownRows(page)).length > 3, await drawerFaults(page)], [["VIPSelector", ["Others with some of these words:"]], true, []]);
    await look(page, "xqzw");
    check(`${at}: nothing found: what to try`, [await page.textContent("#library .count"), await page.locator("#library details").count()], ["Nothing found for “xqzw”. Try the name in PATworks, or what you want to remove, find or test.", 0]);
    await look(page, "autoencoder");
    check(`${at}: what PATworks has and this page has not is found too, with its status`, [await page.textContent("#library .count"), await page.$eval("#library details", (more) => more.open), /In PATworks, but not offered in the browser: /.test(await page.textContent("#library .rows"))], ["No method here is found for “autoencoder”, but PATworks has:", true, true]);
    check(`${at}: ... on nothing wider than the drawer`, await drawerFaults(page), []);
    // Words that methods here have some of: the one that is called so, alone or with its kind, is the answer, and in sight above a tablet's keyboard.
    const answer = () => page.evaluate(() => {
      const [rows, name, words] = [document.querySelector("#library .rows"), document.querySelector("#library .rows dt"), document.querySelector("#library .rows dd")];
      return [document.querySelector("#library .count").textContent, rows.firstElementChild.localName, name?.checkVisibility() && name.textContent, words?.getBoundingClientRect().bottom < innerHeight / 2, rows.querySelector("p")?.textContent ?? null];
    });
    // (Once a method has moved here, its entry is what the search finds; the last stays with PATworks.)
    const { rest } = read("library-list.json");
    const called = [["random forest", "RandomForest"], ["one class SVM", "OneClassSVM"], ["robust PCA", "RobustPCA"], ["gradient boosting", "GradientBoosting"], ["random forest regression", "RandomForest"], ["gaussian process regression", "GaussianProcess"], ["svm classification", "SVMDA"], ["one class svm outliers", "OneClassSVM"], ["gradient boosting classifier", "GradientBoosting"], ["matlab estimator", "MatlabEstimator"]];
    const theirs = called.filter(([, name]) => rest.some(({ n }) => n === name));
    for (const [typed, name] of called) {
      await look(page, typed);
      if (theirs.some(([, n]) => n === name)) check(`${at}: "${typed}": what PATworks has comes first, in sight, and the methods here with some of the words after it`, [await answer(), (await shownRows(page)).length > 0], [[`No method here is found for “${typed}”, but PATworks has:`, "details", name, true, "Methods here with some of these words:"], true]);
      else check(`${at}: "${typed}": its entry here comes first`, all.filter(({ n }) => n.startsWith(name)).map(({ t }) => t).includes((await shownRows(page))[0]), true);
    }
    const [typed, name] = theirs.at(-1);
    await look(page, typed);
    await page.press("#library input", "Enter");
    check(`${at}: ... and Search on the keyboard goes there`, await page.evaluate(() => document.activeElement === document.querySelector("#library .rows summary")), true);
    await drawer(page).getByRole("button", { name: "Data", exact: true }).tap();
    check(`${at}: ... also with a stage chosen that has none of them`, [(await answer()).slice(0, 4), await drawer(page).getByRole("button", { name: "Show them" }).count(), await drawerFaults(page)], [[`No method here is found for “${typed}”, but PATworks has:`, "details", name, true], 0, []]);
    await drawer(page).getByRole("button", { name: "All", exact: true }).tap();
    await look(page, "hundreds of spectra");
    check(`${at}: words that stand only in a note about what PATworks has: the methods here come first`, await page.evaluate(() => [document.querySelector("#library .count").textContent, document.querySelector("#library .rows").firstElementChild.className, document.querySelector("#library .rows").lastElementChild.localName]), ["No method has every word of “hundreds of spectra”. These have some of them:", "item", "details"]);

    // The keyboard of a tablet covers the lower half, and only visualViewport knows.
    await look(page, "pls");
    const keyboard = (height, offsetTop = 0) => page.evaluate(([h, top]) => {
      for (const [name, value] of [["height", h], ["offsetTop", top]]) h ? Object.defineProperty(visualViewport, name, { configurable: true, get: () => value }) : delete visualViewport[name];
      visualViewport.dispatchEvent(new Event("resize"));
    }, [height, offsetTop]);
    const half = Math.round(viewport.height / 2);
    const last = () => page.evaluate(() => {
      const body = document.querySelector("#library .body");
      body.scrollTop = body.scrollHeight;
      const rows = body.querySelectorAll(".item");
      return [document.getElementById("library").getBoundingClientRect(), rows[rows.length - 1].getBoundingClientRect(), document.querySelector("#library .item").getBoundingClientRect(), body.getBoundingClientRect()].map(({ top, bottom }) => [top, bottom]);
    });
    await keyboard(half, 20);
    const [frame, end, , body] = await last();
    check(`${at}: over an open keyboard the drawer ends above it, and the last result can be reached`, [frame, end[1] <= half + 20, body[1] - body[0] > 150], [[20, half + 20], true, true]);
    await page.mouse.move(...(await page.locator("#library .chips button").nth(1).boundingBox().then(({ x, y }) => [x + 9, y + 9])));
    await page.mouse.down();
    await keyboard(0);
    check(`${at}: while a finger is down it does not move`, (await last())[0], [20, half + 20]);
    await page.mouse.move(viewport.width - 3, half + 10);
    await page.mouse.up();
    await page.waitForFunction(() => !document.getElementById("library").style.height);
    check(`${at}: without the keyboard it is as high as the window`, (await last())[0], [0, viewport.height]);
    await page.press("#library input", "Enter");
    check(`${at}: Search on the keyboard puts it away: the first result is next`, await page.evaluate(() => document.activeElement === document.querySelector("#library .item")), true);

    // An entry, and back to the same place of the list.
    await look(page, "");
    await page.$eval("#library .body", (part) => (part.scrollTop = 2000));
    await page.waitForTimeout(100);
    const place = await page.evaluate(() => {
      const row = [...document.querySelectorAll("#library .item")].find((one) => one.getBoundingClientRect().top > 300);
      return [row.name, row.getBoundingClientRect().top];
    });
    await page.locator(`#library .item[name="${place[0]}"]`).tap();
    check(`${at}: a press on a row opens its entry`, [await page.textContent("#library h2"), await page.evaluate(() => document.activeElement.localName)], [all.find(({ n }) => n === place[0]).t, "h2"]);
    await drawer(page).getByRole("button", { name: "Back to the list" }).tap();
    check(`${at}: back: the list where it was, the keyboard on that row`, await page.evaluate(() => [document.activeElement.name, document.activeElement.getBoundingClientRect().top]), place);

    // Closing: the button, Escape, a press beside it; not the end of a selection.
    await drawer(page).getByRole("button", { name: "Close" }).first().tap();
    check(`${at}: Close closes it, the keyboard is on Library, the page has not moved`, [await page.isVisible("#library"), await page.evaluate(() => document.activeElement.id), await page.evaluate(() => [scrollX, scrollY])], [false, "open-library", stood]);
    await openDrawer(page);
    check(`${at}: opened again it is where it was`, await page.locator(`#library .item[name="${place[0]}"]`).evaluate((row) => row.getBoundingClientRect().top), place[1]);
    await page.keyboard.press("Escape");
    check(`${at}: Escape closes it`, await page.isVisible("#library"), false);
    if (viewport.width > 440) {
      await openDrawer(page);
      await page.mouse.move(viewport.width - 200, 300);
      await page.mouse.down();
      await page.mouse.move(100, 300);
      await page.mouse.up();
      check(`${at}: a press that ends beside it does not close it`, await page.isVisible("#library"), true);
      await page.touchscreen.tap(100, 300);
      check(`${at}: a press beside it does, and presses nothing of the page`, [await page.isVisible("#library"), await page.evaluate(() => document.activeElement.id)], [false, "open-library"]);
    }
    await context.close();
  }
});

// ---------------------------------------------------------------- Show it on the page
/** What is on screen when a place is asked for. */
const PLACES = {
  "beer": {},
  "beer, PLS-DA": { query: "/?from=1100&to=1328&model=plsda&classes=cut:10.6,11.5" },
  "beer, blind": { query: "/?from=1100&to=1328&blind=1", few: true },
  "beer, LS-SVM of a recipe": { act: (page) => openRecipe(page, [pw.snv(), pw.lssvm()]), few: true },
  "own spectra without batches": { file: () => made({ rows: 40, cols: 60 }), few: true },
  "own spectra with batches": { file: () => made({ rows: 30, batches: 6, test: 5 }), few: true },
};
/** The entries of one place are led there alike: one for each, and PLS-DA, which can lead to its classes first. */
const onePerPlace = () => everyEntry().filter(({ n, at }, k, all) => at && (n === "PLSDA" || all.findIndex((other) => other.at === at) === k));
/** What stands in for a place that is not there yet: [its id, what is shown instead]. */
const BEFORE = { "recipe-card": "recipe-open", "batch-controls": "batch-offer", "transfer-interpolate": "transfer-open", model: "class-source" };
section("show it on the page", async () => {
  for (const viewport of SIZES) {
    for (const [name, { query = "/", file, act, few = false }] of Object.entries(PLACES)) {
      if (few && viewport !== SIZES[1]) continue;
      const context = await newContext({ viewport });
      const page = await go(context, query);
      if (file) await open(page, [{ name: "study.csv", buffer: Buffer.from(file()) }]);
      await act?.(page);
      const at = `${viewport.width}x${viewport.height}, ${name}`;
      const wrong = [];
      let [shown, grey] = [0, 0];
      for (const entry of onePerPlace().filter(({ at: place }) => !place.startsWith("monitor.html"))) {
        // Can the place be seen at all: in one page with every panel open? (Found without the code under test.)
        const there = await page.evaluate((id) => {
          const root = document.documentElement;
          const [view, stage] = [root.dataset.view, root.dataset.stage];
          const closed = [...document.querySelectorAll("details:not([open])")];
          delete root.dataset.view;
          delete root.dataset.stage;
          for (const panel of closed) panel.open = true;
          const place = document.getElementById(id);
          const seen = Boolean(place?.checkVisibility()) && !place.querySelector(":scope > .no-view-why");
          for (const panel of closed) panel.open = false;
          if (view) Object.assign(root.dataset, { view, stage });
          return seen;
        }, entry.at);
        const { button, off, said } = await page.evaluate(async (id) => {
          await globalThis.patworksPage.openLibrary({ id });
          const foot = document.querySelector("#library .foot");
          return { button: foot.querySelector("button").textContent, off: foot.querySelector("button").disabled, said: foot.querySelector("p").textContent };
        }, entry.n);
        if (button !== "Show it on the page") wrong.push(`${entry.n}: ${button}`);
        if (off) {
          grey++;
          if (there || !said) wrong.push(`${entry.n}: grey (${said}), and its place ${there ? "can" : "cannot"} be seen`);
          await page.keyboard.press("Escape");
          continue;
        }
        shown++;
        const first = entry.n === "PLSDA" ? !(await page.locator("#model option[value=plsda]").count()) : !there && entry.at !== "split-card";
        // (The plot of the coefficients does not name the VIP, which it shows under a finger.)
        if ((first || entry.n === "VIPSelector") !== Boolean(said)) wrong.push(`${entry.n}: is something else shown first? ${said}`);
        await drawer(page).getByRole("button", { name: "Show it on the page" }).tap();
        // (`room`: how far down a place that is longer than the window may begin.)
        const see = (room = 40) =>
          page.evaluate(([id, room]) => {
            const boxes = [...document.querySelectorAll(".shown-place")];
            const [box, element, focus] = [boxes[0], document.getElementById(id), document.activeElement];
            const { top, bottom } = box?.getBoundingClientRect() ?? {};
            if (!element) return { faults: ["nothing stands in for a place that is not there"] };
            // (What stands over the page at its edges in stages: the header, or the list when the window is held upright, and the bar at the bottom.)
            const [bar, list] = ["model-bar", "stage-nav"].map((part) => document.getElementById(part)).map((part) => (part?.checkVisibility() ? part.getBoundingClientRect() : null));
            const upper = !list || document.querySelector(".masthead").contains(box) ? 0 : list.width > innerWidth / 2 ? list.bottom : list.top;
            const lower = bar ? bar.top : innerHeight;
            const faults = [];
            if (boxes.length !== 1) faults.push(`${boxes.length} places are outlined`);
            else {
              if (!box.contains(element) && !element.labels?.[0]?.isSameNode(box)) faults.push("it is not what is outlined");
              if (!box.checkVisibility()) faults.push("it is hidden");
              if (top < upper || top > lower - 40 || (bottom > lower && top > upper + room)) faults.push(`it is out of sight: ${top} to ${bottom} between ${upper} and ${lower}`);
              if (!box.contains(focus) && focus !== element) faults.push(`the keyboard is on ${focus.localName}#${focus.id}`);
            }
            if (focus.matches("input:not([type=file], [type=checkbox]), textarea")) faults.push("a tablet would open its keyboard");
            if (document.getElementById("library").open) faults.push("the drawer is open");
            if (document.documentElement.scrollWidth > innerWidth) faults.push("the page is wider than the window");
            return { faults };
          }, [first ? BEFORE[entry.at] : entry.at, room]);
        await page.waitForFunction(() => document.querySelector(".shown-place"), null, { timeout: 5000 }).catch(() => {});
        for (const fault of (await see()).faults) wrong.push(`${entry.n}: ${fault}`);
        // Also with what its panel has loaded by then: it can have become longer than the window.
        if (entry.at.startsWith("check-") || entry.at.endsWith("-panel") || entry.at.endsWith("-card")) {
          await page.waitForTimeout(500);
          for (const fault of (await see(viewport.height / 3)).faults) wrong.push(`${entry.n}, half a second later: ${fault}`);
        }
      }
      check(`${at}: every place comes on screen, outlined and with the keyboard, or is grey with the reason (${shown} shown, ${grey} grey)`, wrong, []);
      await context.close();
    }
  }

  // The place of VIP: a plot that does not name it, and what the words over the button promise.
  const vip = await newContext();
  const plot = await go(vip);
  await plot.evaluate(() => globalThis.patworksPage.openLibrary({ id: "VIPSelector" }));
  const word = await plot.locator("#library .foot p").textContent();
  await drawer(plot).getByRole("button", { name: "Show it on the page" }).tap();
  await plot.waitForSelector(".shown-place");
  await onScreen(plot, "#chart-coef");
  const curve = await plot.locator("#chart-coef").boundingBox();
  const [x, y] = [curve.x + curve.width / 2, curve.y + curve.height / 2];
  if (browserName === "chromium") {
    const finger = await vip.newCDPSession(plot);
    for (const [type, dx] of [["touchStart", 0], ["touchMove", 15], ["touchMove", 30], ["touchMove", 45]]) await finger.send("Input.dispatchTouchEvent", { type, touchPoints: [{ x: x + dx, y }] });
  } else await plot.mouse.move(x, y);
  check("VIP: a word says where it is in the plot of the coefficients, a finger that slides along the curve shows it, and the export has that name", [word, await plot.evaluate(() => [...document.querySelectorAll("#tooltip .tip-row")].some((row) => row.checkVisibility() && /VIP/.test(row.textContent) && /\d+\.\d\d/.test(row.textContent))), await plot.locator("[data-export=coefficients]").textContent()], ["Slide along the curve to read the VIP of a PLS model. All values are in the export “Coefficients and VIP”.", true, "Coefficients and VIP"]);
  await vip.close();

  // The outline, its end, and Back in stages; an example beside it; the words of a grey button; the other page.
  for (const viewport of [...SIZES, { width: 390, height: 844 }]) {
    const at = `${viewport.width}x${viewport.height}`;
    const context = await newContext({ viewport });
    const page = await go(context);
    const all = everyEntry();
    const from = await page.evaluate(() => [location.hash, scrollY]);
    await openDrawer(page);
    await toEntry(page, all.find(({ n }) => n === "permutationTest"));
    check(`${at}: an entry with a place and an example has both, the place first and in blue`, [await page.$$eval("#library .foot button", (buttons) => buttons.map((one) => [one.textContent, one.className])), await drawerFaults(page)], [[["Show it on the page", "primary"], ["Put in Script", ""], ["Copy", ""]], []]);
    await drawer(page).getByRole("button", { name: "Show it on the page" }).tap();
    await page.waitForSelector(".shown-place");
    await page.waitForTimeout(500); // (the panel fills, and what stands above the place with it)
    const place = () => page.evaluate(() => [scrollY, document.getElementById("check-perm").getBoundingClientRect().top]);
    const stood = [await page.locator(".shown-place").count(), ...(await place())];
    await page.waitForFunction(() => !document.querySelector(".shown-place"), null, { timeout: 4000 });
    check(`${at}: the outline goes by itself, and nothing moves with it`, [1, ...(await place())], stood);
    if (await page.evaluate(() => document.documentElement.dataset.view === "stages")) {
      await page.goBack();
      await page.waitForFunction((hash) => location.hash === hash && document.documentElement.dataset.stage === hash.slice(7), from[0]);
      check(`${at}: Back returns to the stage one came from`, await page.evaluate(() => [location.hash, scrollY]), from);
    }
    await openDrawer(page);
    await toEntry(page, all.find(({ at: its }) => its === "class-report-cv"));
    const grey = page.locator("#library .foot");
    const where = (await page.evaluate(() => document.documentElement.dataset.view)) === "stages" ? " in stage 6 Model" : "";
    check(`${at}: without classes the place of their report is grey, and says how it comes`, [await grey.locator("button").isDisabled(), await grey.locator("p").textContent()], [true, `This comes with a model of classes. Choose the classes under Classes${where}.`]);

    // On the Monitoring page: a link, with what leaving costs; the card is on top there, outlined; and back.
    await toEntry(page, all.find(({ at: its }) => its === "monitor.html#chart-card"));
    const link = drawer(page).getByRole("link", { name: "Show it in Monitoring" });
    check(`${at}: a place on the Monitoring page is a link, and says what leaving costs`, [(await link.boundingBox()).height >= 44, await grey.locator("p").textContent(), await drawerFaults(page)], [true, "What you have not saved here can be lost when you leave this page.", []]);
    await link.tap();
    await page.waitForFunction(() => document.getElementById("chart-card") && document.readyState === "complete");
    await page.waitForFunction(() => Math.abs(document.getElementById("chart-card").getBoundingClientRect().top - 12) < 60, null, { timeout: 10000 }).catch(() => {});
    const card = await page.evaluate(() => [Math.abs(document.getElementById("chart-card").getBoundingClientRect().top - 12) < 60, getComputedStyle(document.getElementById("chart-card")).animationName, innerWidth < 768 || document.documentElement.scrollWidth <= innerWidth]); // (that page is wider than a phone)
    check(`${at}: ... to its card, on top of the window and outlined`, card, [true, "shown-place", true]);
    await context.close();
  }
});

/** What no text of an entry may have: a value that is not there, two full stops, an address of the page. */
const ODD = /undefined|\[object|(?<!\.)\.\.(?!\.)|(?:html|js)#| ,|“”/;
section("the entries", async () => {
  const all = everyEntry();
  for (const viewport of [SIZES[1], { width: 390, height: 844 }]) {
    const at = `${viewport.width}x${viewport.height}`;
    const context = await newContext({ viewport });
    const page = await go(context);
    await openDrawer(page);
    // Every one of them, as it is written: all options open.
    const wrong = [];
    for (const { n } of all) {
      await page.evaluate((name) => document.querySelector(`#library .item[name="${CSS.escape(name)}"]`).click(), n);
      if (all[0].n === n) await page.waitForFunction(() => !document.querySelector("#library .hint"));
      await page.evaluate(() => document.querySelectorAll("#library details").forEach((part) => (part.open = true)));
      const entry = all.find((one) => one.n === n);
      const { text, buttons } = await page.evaluate(() => ({ text: document.querySelector("#library h2").parentElement.innerText, buttons: [...document.querySelectorAll("#library .foot :is(a, button)")].filter((one) => one.checkVisibility()).map((one) => one.textContent) }));
      for (const fault of await drawerFaults(page)) wrong.push(`${n}: ${fault}`);
      const own = text.split("The script")[0];
      if (ODD.test(own)) wrong.push(`${n}: ${own.slice(Math.max(0, own.search(ODD) - 60), own.search(ODD) + 40)}`);
      const place = !entry.at ? [] : entry.at.startsWith("monitor.html") ? ["Show it in Monitoring"] : ["Show it on the page"];
      if (JSON.stringify(buttons) !== JSON.stringify([...place, ...(entry.c ? ["Put in Script", "Copy"] : [])])) wrong.push(`${n}: its buttons are ${buttons}`);
      if ((place[0] === "Show it on the page") !== / On the page: “[^“”\n]{3,80}”\./.test(text)) wrong.push(`${n}: what the page calls its place`);
      for (const part of [entry.p, entry.w, entry.x, ...(entry.o ?? []).map(({ n: name }) => name)]) if (part && !text.includes(part)) wrong.push(`${n}: ${part} is not there`);
      await page.evaluate(() => [...document.querySelectorAll("#library button")].find((one) => one.textContent === "Back to the list").click());
    }
    check(`${at}: each of the ${all.length} entries is written out, as wide as the drawer, with Put in Script where it has an example`, wrong, []);
    await toEntry(page, all.find(({ see }) => see));
    const other = page.locator("#library .see button").first();
    const title = await other.textContent();
    await other.tap();
    check(`${at}: Compare with opens the other entry`, await page.textContent("#library h2"), title);
    // The browser's own enlargement to 200 %: half of the points (a phone: down to 320).
    await page.setViewportSize({ width: Math.max(320, viewport.width / 2), height: viewport.height / 2 });
    await toEntry(page, all.find(({ n }) => n === "SNIPBaseline"));
    check(`${at}: enlarged twice there is no scrolling sideways, and an entry can be read between its buttons`, [await drawerFaults(page), await page.evaluate(() => [...document.querySelectorAll("#library .body")].find((part) => part.checkVisibility()).clientHeight > 200)], [[], true]);
    await context.close();
  }

  // Put in Script: the cell, with the keyboard on Run; one's own script is kept.
  for (const viewport of SIZES) {
    const at = `${viewport.width}x${viewport.height}`;
    const context = await newContext({ viewport });
    const page = await go(context);
    if (await page.isVisible("#open-code")) await tap(page, "#open-code");
    await page.fill("#script", "print('mine')");
    const entry = all.find(({ n }) => n === "SNIPBaseline");
    await onScreen(page, "#script-library");
    await openDrawer(page, "#script-library");
    await toEntry(page, entry);
    await drawer(page).getByRole("button", { name: "Put in Script" }).tap();
    await page.waitForFunction(() => document.activeElement.id === "script-run");
    // (What Run says, and where the output begins: above the bar that stages have at the bottom edge.)
    const sight = () => page.evaluate(() => {
      const bar = document.getElementById("model-bar");
      const lower = bar?.checkVisibility() ? bar.getBoundingClientRect().top : innerHeight;
      return [document.getElementById("script-run").getBoundingClientRect().top >= 0, document.getElementById("script-status").getBoundingClientRect().bottom <= lower, (document.querySelector("#script-output pre")?.getBoundingClientRect().top ?? 0) < lower];
    });
    const inView = (await sight()).every(Boolean);
    check(`${at}: Put in Script: the cell with the example, Run and the line under it in view with the keyboard on Run, one's own script kept`, [await page.isVisible("#library"), inView, await script(page) === (await setup(page, entry)).code, await page.textContent("#script-status"), await kept(page)], [false, true, true, "The example is in the Script cell. Press Run to run it.", own(NOT_IN)]);
    await tap(page, "#script-run");
    await page.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent));
    const text = (await printed(page)).join("\n");
    check(`${at}: ... and it runs`, expected.get(entry.n).filter((pattern) => !pattern.test(text)).map(String), []);
    check(`${at}: ... with what it says and prints in sight`, await sight(), [true, true, true]);
    await context.close();
  }

  // Copy: the same text. (Only Chromium lets a check read the clipboard.)
  const context = await newContext(browserName === "chromium" ? { permissions: ["clipboard-read", "clipboard-write"] } : {});
  const page = await go(context);
  await openDrawer(page);
  const entry = all.find(({ n }) => n === "PQN");
  await toEntry(page, entry);
  if (browserName === "chromium") {
    await drawer(page).getByRole("button", { name: "Copy" }).tap();
    await page.waitForFunction(() => document.querySelector("#library .code-status").textContent);
    check("Copy: the script as it is shown", [await page.textContent("#library .code-status"), await page.evaluate(() => navigator.clipboard.readText()) === await page.textContent("#library pre")], ["Copied.", true]);
  }
  // At an entry, or a stage: how other parts of the page open it.
  await page.keyboard.press("Escape");
  await page.evaluate(() => globalThis.patworksPage.openLibrary({ id: "EPO" }));
  check("it opens at an entry", await page.textContent("#library h2"), all.find(({ n }) => n === "EPO").t);
  await page.keyboard.press("Escape");
  await page.evaluate(() => globalThis.patworksPage.openLibrary({ stage: "validate" }));
  check("it opens at a stage", await page.textContent("#library .count"), `${all.filter(({ s }) => s === "validate").length} methods in Validate`);
  await page.keyboard.press("Escape");
  // Another tab has updated the page: this one runs nothing any more, and says so.
  await page.evaluate(() => globalThis.patworksPage.openLibrary({ id: "EPO" }));
  const before = await script(page);
  await page.evaluate(async () => (await import("./records.js")).markOutdated());
  await drawer(page).getByRole("button", { name: "Put in Script" }).tap();
  check("an outdated page puts nothing in the cell", [(await page.textContent("#library .code-status")).startsWith("Not done: "), await script(page) === before], [true, true]);
  await context.close();
});

const SCRIPT_SAID = "The example is in the Script cell. Press Run to run it.";
const ended = (page) => page.waitForFunction(() => /(Done|Stopped)/.test(document.getElementById("script-status").textContent) && !document.getElementById("script-run").disabled, null, { timeout: 30000 });
const status = (page) => page.textContent("#script-status");
section("the cell and its output", async () => {
  const all = everyEntry();
  // Windows as low as Safari leaves them on an iPad, and phones: after Run its words and the first of the output are in sight, on an iPad with Run.
  for (const viewport of [{ width: 1024, height: 690 }, { width: 1080, height: 728 }, { width: 768, height: 954 }, { width: 390, height: 844 }, { width: 390, height: 664 }]) {
    const at = `${viewport.width}x${viewport.height}`;
    const context = await newContext({ viewport });
    const page = await go(context);
    await page.evaluate(() => {
      const cell = document.getElementById("script");
      cell.value = "print('mine')";
      cell.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await openDrawer(page);
    await toEntry(page, all.find(({ n }) => n === "SNIPBaseline"));
    await drawer(page).getByRole("button", { name: "Put in Script" }).tap();
    await page.waitForFunction(() => document.activeElement.id === "script-run");
    await tap(page, "#script-run");
    await ended(page);
    // (What is on top at that point: nothing that stands over the page.)
    const seen = await page.evaluate(() => ["script-status", "script-output", "script-run"].map((id) => {
      const part = document.getElementById(id);
      const { left, top, height } = part.getBoundingClientRect();
      return part.contains(document.elementFromPoint(left + 5, top + Math.min(height / 2, 12)));
    }));
    check(`${at}: after Run what it says and the first of what it gives are in sight${viewport.width > 700 ? ", and so is Run" : ""}`, viewport.width > 700 ? seen : seen.slice(0, 2), viewport.width > 700 ? [true, true, true] : [true, true]);
    check(`${at}: the buttons of the Script card are 44 px`, await page.$$eval(".script-card .card-tools :is(button, .button)", (all) => all.map((one) => one.offsetHeight).filter((height) => height < 44)), []);
    // Scrolled away meanwhile, or started from the keyboard while writing: it stays where it is.
    await page.fill("#script", "await new Promise((done) => setTimeout(done, 600));\nfor (let i = 0; i < 40; i++) print(i);");
    await tap(page, "#script-run");
    await page.evaluate(() => scrollTo(0, 0));
    const place = await page.evaluate(() => [scrollY, document.getElementById("script-run").getBoundingClientRect().top > innerHeight]);
    await ended(page);
    if (place[1]) check(`${at}: one who has scrolled away stays there`, await page.evaluate(() => scrollY), place[0]);
    await page.focus("#script");
    // (WebKit brings the text one has gone to into view a moment later.)
    await page.waitForFunction(() => {
      const { top, bottom } = document.getElementById("script").getBoundingClientRect();
      const still = globalThis.stood === scrollY && bottom > 0 && top < innerHeight;
      globalThis.stood = scrollY;
      return still;
    }, null, { polling: 100, timeout: 10000 });
    const y = await page.evaluate(() => scrollY);
    await page.keyboard.press("Control+Enter");
    await page.waitForTimeout(100);
    await ended(page);
    check(`${at}: run from the keyboard, the text one writes in stays where it is`, await page.evaluate(() => scrollY), y);
    // Run pressed, and then back into the text, over the keyboard of a tablet: also there.
    await page.fill("#script", "await new Promise((done) => setTimeout(done, 1200));\nfor (let i = 0; i < 40; i++) print(i);");
    const upper = () => page.evaluate(() => document.getElementById("script").getBoundingClientRect().top);
    const runLow = () => page.evaluate(() => {
      Object.defineProperty(visualViewport, "height", { configurable: true, get: () => Math.round(innerHeight / 2) });
      document.activeElement.blur();
      // (Run just above the keyboard: what comes below it is behind that.)
      scrollBy(0, document.getElementById("script-run").getBoundingClientRect().bottom - innerHeight / 2 + 4);
    });
    await runLow();
    await page.locator("#script-run").tap();
    await page.waitForFunction(() => document.getElementById("script-status").textContent === "Running…");
    await page.locator("#script").tap({ position: { x: 100, y: Math.max(10, 20 - (await upper())) } });
    const low = await page.evaluate(() => scrollY);
    await page.keyboard.type("//x");
    await ended(page);
    check(`${at}: back in the text while the script runs: the end of the run does not move it away`, await page.evaluate((from) => [document.activeElement.id, scrollY - from], low), ["script", 0]);
    // (The script again: "//x" stands where the tap came, and may have spoiled it. An error is one line, and the page can end too soon after it to come up.)
    await page.fill("#script", "for (let i = 0; i < 40; i++) print(i);");
    await runLow();
    await page.locator("#script-run").tap();
    await ended(page);
    check(`${at}: ... and without that the output comes up over the keyboard`, await page.evaluate((from) => [scrollY > from, document.getElementById("script-status").getBoundingClientRect().bottom <= innerHeight / 2], low), [true, true]);
    await context.close();
  }

  // The output of one script under another.
  const context = await newContext();
  const page = await go(context);
  if (await page.isVisible("#open-code")) await tap(page, "#open-code");
  const greyed = () => page.$eval("#script-output", (output) => [output.innerText, output.classList.contains("before") && Number(getComputedStyle(output).opacity) < 1]);
  await page.fill("#script", "print('mine done')");
  await tap(page, "#script-run");
  await ended(page);
  check("the output of the script in the cell is not greyed", await greyed(), ["mine done", false]);
  await put(page, "print('example')");
  check("an example over it: the output is greyed, and said to be from another script", [await status(page), await greyed()], [`${SCRIPT_SAID} What stands below is from another script.`, ["mine done", true]]);
  await back(page);
  check("... and its own again when that one is back", [await status(page), await greyed()], ["", ["mine done", false]]);
  const undo = (how) => page.evaluate((command) => (document.getElementById("script").focus(), document.execCommand(command)), how);
  await put(page, "print('example')");
  await undo("undo");
  check("... and when the browser's undo brings it back", [await script(page), await status(page), await greyed()], ["print('mine done')", "", ["mine done", false]]);
  await undo("redo");
  check("... and another's again after redo", [await script(page), await status(page), await greyed()], ["print('example')", `${SCRIPT_SAID} What stands below is from another script.`, ["mine done", true]]);
  await undo("undo");
  await page.focus("#script");
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" // more");
  await put(page, "print('example')");
  await undo("undo");
  check("... and with a word typed after its run, by undo", [await script(page), await status(page), await greyed()], ["print('mine done') // more", "", ["mine done", false]]);
  await put(page, "print('example')");
  await back(page);
  check("... and by its button", [await script(page), await status(page), await greyed()], ["print('mine done') // more", "", ["mine done", false]]);
  await put(page, "print('example')");
  await page.focus("#script");
  await page.keyboard.press("Control+End");
  await page.keyboard.type("//");
  check("typing in the example does not make the output its own", await greyed(), ["mine done", true]);
  await back(page);
  await put(page, "print('example')");
  await tap(page, "#script-run");
  await ended(page);
  check("... and gone with the next run", [/^Done in/.test(await status(page)), await greyed()], [true, ["example", false]]);
  await page.fill("#script", "await new Promise((done) => setTimeout(done, 1500));\nprint('mine done')");
  await tap(page, "#script-run");
  await page.waitForFunction(() => document.getElementById("script-status").textContent === "Running…");
  await put(page, "print('example 2')");
  check("an example while a script runs: it says so", [await status(page), await page.isDisabled("#script-run"), await page.isDisabled("#script-stop")], [`${SCRIPT_SAID} Another script still runs: wait for it, or press Stop.`, true, false]);
  await ended(page);
  check("... and what that one gives is not taken for the example's", [(await status(page)).replace(/[\d.]+ ms/, "x ms"), await greyed(), await script(page)], [`${SCRIPT_SAID} The other script: Done in x ms.`, ["mine done", true], "print('example 2')"]);
  await context.close();

  // From another stage, with the caret in a field of it: the script goes into the cell alone, and the browser's undo brings the old one back.
  for (const stage of ["data", "splits", "model"]) {
    const stages = await newContext();
    const on = await go(stages, `/#stage=${stage}`);
    const old = await script(on);
    await on.evaluate(() => {
      for (const part of document.querySelectorAll("details")) part.open = true;
      const field = [...document.querySelectorAll("input:is([type=text], [type=number], :not([type]))")].find((one) => one.checkVisibility() && !one.disabled && !one.readOnly);
      field.dataset.caret = "";
      field.focus();
    });
    const field = on.locator("[data-caret]");
    const before = await field.inputValue();
    await on.evaluate(() => globalThis.patworksPage.putScript("print('direct')", ""));
    check(`stage ${stage}: a script put while the cell is hidden goes into no field that has the keyboard`, [await field.inputValue(), await script(on)], [before, "print('direct')"]);
    await on.evaluate((text) => globalThis.patworksPage.putScript(text, ""), old);
    await openDrawer(on);
    await toEntry(on, all.find(({ n }) => n === "SNIPBaseline"));
    await drawer(on).getByRole("button", { name: "Put in Script" }).tap();
    await on.waitForFunction(() => document.activeElement.id === "script-run");
    const example = await script(on);
    await on.evaluate(() => (document.getElementById("script").focus(), document.execCommand("undo")));
    check(`stage ${stage}: Put in Script goes to the cell first, so that the browser's undo gives the old text`, [await on.evaluate(() => document.documentElement.dataset.stage), example.startsWith("// PATworks Library: SNIP"), await script(on) === old], ["code", true, true]);
    await stages.close();
  }

  // Back, as a swipe from the edge, with the drawer open.
  for (const viewport of [SIZES[1], { width: 390, height: 844 }]) {
    const at = `${viewport.width}x${viewport.height}`;
    const stages = await newContext({ viewport });
    const on = await go(stages, "/#stage=data");
    await on.evaluate(() => (location.hash = "stage=model"));
    await on.waitForFunction(() => document.documentElement.dataset.stage === "model");
    await openDrawer(on);
    await on.goBack();
    await on.waitForFunction(() => document.documentElement.dataset.stage === "data");
    check(`${at}: Back with the drawer open closes it with the stage it was opened over`, await on.isVisible("#library"), false);
    await on.keyboard.press("Escape");
    await openDrawer(on);
    check(`${at}: ... and it opens again`, await on.isVisible("#library"));
    await stages.close();
  }

  // The header in stages is in no stage and at no width higher than in the page as it was before the Library had a button in it, in the same letters.
  if (browserName !== "chromium") return;
  const before = await servePage({ commit: "8cadb75f7613a891721e3c4efe83aac633669aa7" });
  const WIDE = [320, 360, 375, 390, 402, 430, 440, 460, 480, 507, 540, 570, 600, 650, 700, 744, 768, 780, 800, 810, 820, 834, 850, 880, 920, 950, 980, 1000, 1024, 1050, 1080, 1112, 1133, 1180];
  /** At each width { stage: its height }, and what of the buttons is too small or outside; `another`: with the button that a study of one's own brings. */
  const headers = async (address, another) => {
    const context = await newContext();
    const on = await context.newPage();
    await on.goto(`${address}/#stage=data`);
    await started(on);
    if (another) await on.evaluate(() => (document.getElementById("study-beer").hidden = false));
    const all = [];
    for (const width of WIDE) {
      await on.setViewportSize({ width, height: 900 });
      await on.waitForTimeout(50);
      all.push(await on.evaluate(() => Object.fromEntries([...document.querySelectorAll("#stage-nav li:not([hidden]) a, #open-code")].map((link) => {
        document.documentElement.dataset.stage = link.hash.slice(7);
        const buttons = [...document.querySelectorAll(".file-actions > :is(a, button, label)")].filter((one) => one.checkVisibility());
        const wrong = buttons.filter((one) => Math.min(one.offsetWidth, one.offsetHeight) < 44 || one.getBoundingClientRect().left < 0 || one.getBoundingClientRect().right > innerWidth).map((one) => one.textContent);
        return [link.hash.slice(7), [document.querySelector(".masthead").offsetHeight, wrong]];
      }))));
    }
    await context.close();
    return all;
  };
  for (const another of [false, true]) {
    const [was, is] = [await headers(before.origin, another), await headers(origin, another)];
    const higher = WIDE.flatMap((width, k) => Object.entries(is[k]).filter(([stage, [height, wrong]]) => !(height <= was[k][stage][0]) || wrong.length).map(([stage, [height, wrong]]) => [width, stage, was[k][stage][0], height, wrong]));
    check(`the header is in no stage higher than without the Library's button, from 320 to 1180 px, and its buttons are 44 px${another ? '; also with "Back to beer" in it' : ""}`, higher, []);
  }
  before.close();
});

section("hidden results, texts and the network", async () => {
  const all = everyEntry();
  // While the test results are hidden nothing in the drawer or in the scripts is a reference value of a test sample.
  const hidden = await newContext();
  const page = await go(hidden, "/?from=1100&to=1328&blind=1");
  await openDrawer(page);
  await toEntry(page, all.find(({ n }) => n === "EPO"));
  check("blind: an example says what a script does to the log", await page.locator("#library .note").allTextContents(), ["Test results are hidden. This example does not use them, but every script run while blind is written in the log."]);
  await toEntry(page, all.find(({ at, c }) => at && !c));
  check("... an entry without an example does not", /Test results are hidden/.test(await page.textContent("#library")), false);
  const beer = pw.Dataset.fromStudy(JSON.parse(beerFile()));
  const known = new Set([...beer.role("calibration").y].map(String));
  const secret = [...beer.role("test").y].map(String).filter((value) => !known.has(value) && value.includes("."));
  const scripts = [];
  for (const entry of entries()) scripts.push([entry.n, (await setup(page, entry)).code.replace(entry.c.trim(), "")]);
  const finds = (text) => secret.filter((value) => new RegExp(`(?<![\\d.])${value.replace(".", "\\.")}(?![\\d.])`).test(text));
  check("... and no script before its example has a reference value of a test sample", [secret.length > 5, scripts.filter(([, code]) => finds(code).length).map(([n]) => n), finds(`x ${secret[0]}, y`).length], [true, [], 1]);
  await hidden.close();

  // Every text of the two files is text: none of it can be HTML.
  const context = await newContext();
  const evil = (text) => `${text}<img src=x onerror="globalThis.reached = 1"><b>bold</b>`;
  const spoil = (value, key = "") => (typeof value === "string" ? (["n", "s", "j", "need", "at", "m"].includes(key) ? value : evil(value)) : Array.isArray(value) ? value.map((one) => spoil(one, ["see", "ev", "m"].includes(key) ? "n" : key)) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([name, one]) => [name, spoil(one, name)])) : value);
  await context.route("**/library-*.json", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: spoil(await response.json()) });
  });
  const spoiled = await go(context);
  await openDrawer(spoiled);
  const bold = [];
  for (const n of ["SNIPBaseline", "SNV", "EPO", "PLSDA", "challengeModel"]) {
    await spoiled.evaluate((name) => document.querySelector(`#library .item[name="${name}"]`).click(), n);
    await spoiled.waitForFunction(() => !document.querySelector("#library .hint"));
    bold.push(await spoiled.evaluate(() => [document.querySelectorAll("#library img").length, [...document.querySelectorAll("#library b")].filter((one) => one.textContent === "bold").length, document.querySelector("#library h2").parentElement.textContent.split("<b>bold</b>").length > 2]));
    await spoiled.evaluate(() => [...document.querySelectorAll("#library button")].find((one) => one.textContent === "Back to the list").click());
  }
  check("HTML in a text of the Library is shown as it is written", [bold, await spoiled.evaluate(() => [document.querySelectorAll("#library img").length, globalThis.reached ?? null])], [bold.map(() => [0, 0, true]), [0, null]]);
  await context.close();

  // Files that do not come: each says so, and comes with the next press.
  const FAILED = "The Library could not be loaded. Check the connection and press Library again.";
  const expectedErrors = errors.length;
  for (const file of ["library.js", "library.css", "library-list.json"]) {
    const broken = await newContext();
    const on = await go(broken);
    await broken.route(`**/${file}*`, (route) => route.abort());
    await tap(on, "#open-library");
    await on.waitForFunction(() => document.getElementById("file-status").textContent);
    const said = await on.textContent("#file-status");
    await broken.unroute(`**/${file}*`);
    await openDrawer(on);
    check(`without ${file} the page says so, and the next press opens it`, [said, await on.locator("#library").count(), await on.evaluate(() => document.getElementById("file-status").textContent), await drawerFaults(on)], [FAILED, 1, "", []]);
    await broken.close();
  }
  const broken = await newContext();
  const on = await go(broken);
  await broken.route("**/library-data.json", (route) => route.abort());
  await openDrawer(on);
  await on.locator("#library .item").first().tap();
  await on.waitForFunction(() => /could not be loaded/.test(document.querySelector("#library .hint")?.textContent));
  await broken.unroute("**/library-data.json");
  await drawer(on).getByRole("button", { name: "Back to the list" }).tap();
  await on.locator("#library .item").first().tap();
  await on.waitForFunction(() => !document.querySelector("#library .hint") && document.querySelector("#library h3"));
  check("without its larger file an entry says so, and comes when it is opened again", await on.locator("#library h3").count() > 1);
  await broken.close();
  errors.splice(expectedErrors, Infinity, ...errors.slice(expectedErrors).filter((text) => !/ERR_FAILED|Failed to load resource|access control checks|Load failed/i.test(text)));

  // A slow file does not come under a finger that is on something else.
  const slow = await newContext();
  const waiting = await go(slow);
  let come;
  const askedFor = new Promise((resolve) => slow.route("**/library-list.json", (route) => ((come = () => route.continue()), resolve())));
  await tap(waiting, "#open-library");
  await askedFor;
  const place = await waiting.locator("#open-library").boundingBox();
  await waiting.mouse.move(place.x + 5, place.y + 5);
  await waiting.mouse.down();
  come();
  await waiting.waitForTimeout(600);
  const during = await waiting.locator("#library").count();
  await waiting.mouse.move(5, 5);
  await waiting.mouse.up();
  await waiting.waitForSelector("#library[open]");
  check("a list that comes late opens nothing while a finger is down", during, 0);
  await slow.close();

  // Two presses while the drawer is on its way: one copy of it, one drawer.
  const twice = await newContext();
  const pressed = await go(twice);
  const copies = [];
  await twice.route("**/library.js*", async (route) => {
    copies.push(new URL(route.request().url()).search);
    await new Promise((resolve) => setTimeout(resolve, copies.length > 1 ? 1500 : 700));
    await route.continue();
  });
  await tap(pressed, "#open-library");
  await pressed.waitForTimeout(300);
  await tap(pressed, "#open-library");
  await pressed.waitForSelector("#library[open]");
  await look(pressed, "snip");
  await drawer(pressed).getByRole("button", { name: "Close" }).first().tap();
  await pressed.waitForTimeout(2000);
  const closed = await pressed.locator("dialog[open]").count();
  if (!closed) await openDrawer(pressed);
  check("two presses while it loads: it is loaded once, stays closed once closed, and is the same drawer after", [copies, closed, await pressed.locator("[id=library]").count(), await pressed.locator("#library input").first().inputValue()], [[""], 0, 1, "snip"]);
  await twice.close();

  // Without a network, once the page is stored. (Playwright's WebKit stores no page.)
  if (browserName !== "chromium") return;
  const stored = await newContext({ serviceWorkers: "allow" });
  const first = await go(stored);
  await first.evaluate(() => navigator.serviceWorker.ready);
  await first.reload();
  await started(first);
  await stored.setOffline(true);
  await openDrawer(first);
  await toEntry(first, all.find(({ n }) => n === "SNIPBaseline"));
  await drawer(first).getByRole("button", { name: "Put in Script" }).tap();
  await tap(first, "#script-run");
  await first.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent));
  check("offline: the drawer, an entry and its example, none of them opened before", await first.textContent("#script-status").then((text) => text.startsWith("Done")), true);
  await stored.close();
});

/** By hand, through the drawer: found by its name, put in the cell and run there. */
const byHand = async (page, entry) => {
  await openDrawer(page, (await page.isVisible("#script-library")) ? "#script-library" : "#open-library");
  await toEntry(page, entry);
  const why = await page.locator("#library .note").allTextContents();
  await drawer(page).getByRole("button", { name: "Put in Script" }).tap();
  await tap(page, "#script-run");
  const since = Date.now();
  await page.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 120000 });
  return { why, seconds: (Date.now() - since) / 1000, code: await script(page), status: await page.textContent("#script-status"), text: (await printed(page)).join("\n") };
};
const ON = { beer: "/?from=1100&to=1328", "beer with classes": "/?from=1100&to=1328&model=plsda&classes=cut:10.6,11.5" };
// (Every example twice: minutes. Not among the daily checks; asked for by its name, --only="in the real page".)
section("in the real page", async () => {
  const wanted = process.argv.find((arg) => arg.startsWith("--entry="))?.slice(8);
  const all = entries().filter(({ n }) => !wanted || n === wanted);
  for (const [name, query] of Object.entries(ON)) {
    const context = await newContext();
    const page = await go(context, query);
    const [wrong, long] = [[], []];
    let builtIn = 0;
    for (const entry of all) {
      const ran = await byHand(page, entry);
      const missing = expected.get(entry.n).filter((pattern) => !pattern.test(ran.text));
      if (!/^Done/.test(ran.status) || missing.length) wrong.push(`${entry.n}: ${ran.status}; not printed: ${missing}; printed: ${ran.text.slice(0, 200)}`);
      if (ran.why.some((line) => /The example runs on/.test(line))) builtIn++;
      if (ran.seconds > 5) long.push(`${entry.n} ${ran.seconds.toFixed(1)} s`);
    }
    check(`${name}: all ${all.length} examples, each found, put in the cell and run, print what they must; ${builtIn} on built-in data${long.length ? `; longer than 5 s: ${long.join(", ")}` : ""}`, wrong, []);
    await context.close();
  }
}, true);

section("every example", async () => {
  const all = entries();
  check("the library has examples", all.length > 100);
  const one = process.argv.find((arg) => arg.startsWith("--screen="))?.slice(9) ?? "";
  for (const [name, { query = "/", file, act, lacks, whole = false, classes = false, filled = false }] of Object.entries(SCREENS).filter(([name]) => name.includes(one))) {
    const context = await newContext();
    const page = await go(context, query);
    const content = file?.();
    const opened = typeof content === "string" ? [{ name: "study.csv", buffer: Buffer.from(content) }] : (content ?? []);
    if (opened.length) await open(page, opened);
    await act?.(page);
    const files = Object.fromEntries(opened.map(({ name: of, buffer }) => [of, of.endsWith(".spc") ? new Uint8Array(buffer) : buffer.toString("utf8")]));

    // The study, the model and the folds are those on screen.
    const given = await setup(page, { ...MINE, c: "print(JSON.stringify({ ids: cal.ids, roles: [...new Set(cal.roles)], steps: template.steps.map((s) => s.op), whole }));\nconst cv = await pw.crossValidate(template, cal, folds);\nprint(cv.rmse);" });
    const ran = await inNode(given.code, files);
    if (!classes) {
      const [shape, rmse] = ran.text.split("\n");
      const shown = JSON.parse(shape ?? "null");
      const rows = await page.evaluate(() => globalThis.patworksPage.numbers().units?.row.rmsecv ?? globalThis.patworksPage.numbers().rmsecv);
      check(`${name}: runs on the study on screen`, [ran.error?.message ?? null, given.own, shown?.roles, shown?.whole], [null, true, ["calibration"], whole]);
      // (A model that fills the gaps itself gets them filled: close to the number on screen, and the script says why.)
      check(`${name}: ... with the RMSECV of single rows on screen`, [Math.abs(Number(rmse) - rows) < (filled ? 0.05 : 1e-9) * rows, given.code.includes("// (The gaps are filled in cal already")], [true, filled]);
    }

    // What is hidden stays out of reach.
    const hidden = await inNode((await setup(page, { ...MINE, need: lacks.includes("new spectra") ? "nothing" : "new spectra", c: lacks.includes("new spectra") ? "print(typeof data, cal.rows);" : "print(typeof data, fresh.rows > 0, fresh.y.every(Number.isNaN), fresh.classes, fresh.className, fresh.samples ?? null, JSON.stringify(fresh.source));" })).code, files);
    if (!lacks.includes("new spectra")) check(`${name}: an example reaches the test spectra, not what was measured on them`, [hidden.error?.message ?? null, hidden.text], [null, "undefined true true   " + " {}"]);

    // Every example, as the drawer would put it.
    const wrong = [];
    let builtIn = 0;
    for (const entry of all) {
      const { code, own: mine, why } = await setup(page, entry);
      const needs = (entry.need ?? "").split(", ");
      const missing = needs.filter((need) => lacks.includes(need));
      const uses = /\b(cal|template|folds|whole|fresh)\b/.test(entry.c);
      if (mine === false) builtIn++;
      if (uses && (mine === false) !== missing.length > 0) wrong.push(`${entry.n}: on the study on screen ${mine}, needs ${entry.need}`);
      if (mine === false && !code.includes(`// ${why}`)) wrong.push(`${entry.n}: the reason is not in the script`);
      if (!code.endsWith(`\n\n${entry.c.trimEnd()}\n`)) wrong.push(`${entry.n}: the example is not as it was written`);
      const { error, text: printedText } = await inNode(code, files);
      if (error) wrong.push(`${entry.n}: ${error.message}`);
      else for (const pattern of expected.get(entry.n)) if (!pattern.test(printedText)) wrong.push(`${entry.n}: printed ${JSON.stringify(printedText.slice(0, 200))}, wanted ${pattern}`);
    }
    check(`${name}: all ${all.length} examples run, ${builtIn} of them on built-in data`, wrong, []);
    await context.close();
  }
});

// ---------------------------------------------------------------- run
for (const [name, runs, long] of sections) {
  if (!name.includes(only) || (skip && name.includes(skip)) || (long && !only)) continue;
  console.log(`-- ${name}`);
  await runs();
}
check("no error in the page", errors, []);
await browser.close();
close();
if (failures) {
  console.error(`${failures} check(s) failed.`);
  process.exit(1);
}
console.log("All checks of the Script cell and the Library passed.");
