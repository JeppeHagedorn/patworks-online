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
//     The setup gives no reference value and no class of a test sample.
//
//   NODE_PATH=$(npm root -g) node tools/check_library_page.mjs [--browser=webkit] [--view=stages] [--only=<words of a section>] [--skip=<words>] [--screen=<words of a study of "every example">]
//
// Exits non-zero on any failure.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEngine, run as runExample, synthetic } from "./library_engine.mjs";
import { launchBrowser, servePage } from "./page_browser.mjs";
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
const section = (name, run) => sections.push([name, run]);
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
/** What the line under the cell says of kept scripts, and whether its button is there. */
const kept = (page) =>
  page.$eval("#script-kept", (line) => (line.hidden ? null : [line.firstElementChild.textContent, getComputedStyle(line.lastElementChild).visibility === "visible"]));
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
  check("bytes, or a dataset, are refused with what gives text", [await offered(page), (await printed(page))[0].replace(/ \(line 1\)$/, "")], [[], "TypeError: save(name, text) takes text, such as pw.datasets.toCSV(dataset) or JSON.stringify(value) gives."]);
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
const LIBRARY = process.argv.find((arg) => arg.startsWith("--library="))?.slice(10) ?? fileURLToPath(new URL("../docs/library/", import.meta.url));
const read = (name) => JSON.parse(readFileSync(join(LIBRARY, name), "utf8"));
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
  const nothing = { line() {}, scatter() {} };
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
const IN_CELL = ["writeValidationReport", "exportModel", "removeCosmicRays", "PQN", "SIMCA", "GroupCenter", "challengeModel", "EPO", "SNIPBaseline", "kernelTwoSampleTest"];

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

  for (const entry of some) {
    const ran = await inCell(page, entry);
    check(`beer: ${entry.n} runs in the cell`, [/^Done/.test(ran.status), expected.get(entry.n).filter((pattern) => !pattern.test(ran.text)).map(String)], [true, []]);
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
  check("PCR on screen for an example that takes PLS alone: PLS, with the reason in the script", [takes.text, /\n  \/\/ This method does not take the model on screen \(PCR\): it gets SNV and PLS with 3 components\.\n/.test(takes.code)], ["snv,pls1 3", true]);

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
for (const [name, runs] of sections) {
  if (!name.includes(only) || (skip && name.includes(skip))) continue;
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
