#!/usr/bin/env node
// The Script cell and the Library in the page, by touch, at 1024x768 and
// 768x1024 (wave 11, package w11-drawer):
//   - a script of the person's own is never lost when the page writes another
//     in its place (its settings, an example, the script of a saved analysis):
//     "Put my script back" gives every one back, the last one first, also
//     after a reload, and the browser's undo works beside it;
//
//   NODE_PATH=$(npm root -g) node tools/check_library_page.mjs [--browser=webkit] [--view=stages] [--only=<words of a section>]
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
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

// ---------------------------------------------------------------- run
for (const [name, run] of sections) {
  if (!name.includes(only)) continue;
  console.log(`-- ${name}`);
  await run();
}
check("no error in the page", errors, []);
await browser.close();
close();
if (failures) {
  console.error(`${failures} check(s) failed.`);
  process.exit(1);
}
console.log("All checks of the Script cell and the Library passed.");
