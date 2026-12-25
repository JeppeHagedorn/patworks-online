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
//
//   NODE_PATH=$(npm root -g) node tools/check_library_page.mjs [--browser=webkit] [--view=stages] [--only=<words of a section>]
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { loadEngine } from "./library_engine.mjs";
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

const pw = await loadEngine();
const { origin, close } = await servePage();
const browser = await launchBrowser();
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

// ---------------------------------------------------------------- run
for (const [name, runs] of sections) {
  if (!name.includes(only)) continue;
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
