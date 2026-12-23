#!/usr/bin/env node
// The core of the page in the browser of your choice, in under a minute: it
// starts, beer gives the reference numbers, an analysis saves and opens
// again, blind mode hides the test results, and the layout fits 768 and
// 1024 px, with no number field cutting off its value. tools/check_page.mjs
// and check_monitor_page.mjs check far more, in Chromium.
//
//   NODE_PATH=$(npm root -g) node tools/check_page_core.mjs [--browser=webkit]
//
// (See tools/page_browser.mjs for the browsers, and for what Playwright's
// WebKit is not: Safari on an iPad.)

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { browserName, launchBrowser, root, servePage } from "./page_browser.mjs";
import { idle, openPage } from "./saved_analyses.mjs";

let failures = 0;
const check = (what, actual, wanted) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}: ${JSON.stringify(actual)}${ok ? "" : ` (expected ${JSON.stringify(wanted)})`}`);
};

const { origin, close } = await servePage();
const browser = await launchBrowser();
const errors = [];
const texts = (page, ids) => page.evaluate((list) => list.map((id) => document.getElementById(id).innerText), ids);

// ---------------------------------------------------------------- start and beer
const page = await openPage(browser, origin, errors);
const reference = JSON.parse(readFileSync(join(root, "crates/patworks-core/tests/fixtures/beer_reference.json"), "utf8")).cases.find((c) => c.name === "SNV, 400-2250 nm");
const best = reference.cv[0].bestNumComponents;
check(
  "start: the beer study with the reference's count, RMSECV and RMSEP (SNV, 400-2250 nm)",
  await texts(page, ["tile-lv", "tile-rmsecv", "tile-rmsep"]),
  [String(best), reference.cv[0].rmsecv[best - 1].toFixed(3), reference.pls.rmsep[best - 1].toFixed(3)],
);
await page.selectOption("#lv", "4");
await idle(page);
check("beer: 4 LV: RMSECV, RMSEP, R², bias", await texts(page, ["tile-rmsecv", "tile-rmsep", "tile-r2", "tile-bias"]), ["1.186", "0.792", "0.895", "bias +0.004 % Plato"]);
check("beer: RMSEP at full precision is 0.7921665930", (await page.evaluate(() => globalThis.patworksPage.numbers().rmsep)).toFixed(10), "0.7921665930");
await page.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 30000 });
await page.selectOption("#lv", "5");
await idle(page);
await page.selectOption("#lv", "4");
await idle(page);
check("beer: the worker computes the same", [(await page.evaluate(() => globalThis.patworksPage.engine())).where, (await page.evaluate(() => globalThis.patworksPage.numbers().rmsep)).toFixed(10)], ["worker", "0.7921665930"]);
await page.click("#code-panel summary");
await page.click("#code-run");
await page.waitForFunction(() => /results|rror|ailed/.test(document.getElementById("code-status").textContent), null, { timeout: 60000 });
check("beer: Run it here gives the page's numbers", /^Same results: 40 cross-validation and 20 test predictions/.test(await page.textContent("#code-status")), true);

// A window that predicts nothing: R² CV below zero, in the table with a true minus sign.
await page.selectOption("#pre-scatter", "none");
await page.fill("#window-from", "2150");
await page.press("#window-from", "Enter");
await idle(page);
const r2cv = await page.$$eval("#table-lv tbody tr", (rows) => rows.map((row) => row.cells[3].textContent));
check("table: a negative R² CV has a true minus sign", [r2cv.some((text) => /^−\d/.test(text)), r2cv.filter((text) => !/^−?\d+\.\d{4}$/.test(text))], [true, []]);
await page.click("#preset-full");
await idle(page);

// ---------------------------------------------------------------- save and open
const saveIn = async (target) => {
  const [download] = await Promise.all([target.waitForEvent("download"), target.click("#analysis-save")]);
  return { name: download.suggestedFilename(), path: await download.path() };
};
const openIn = async (target, path) => {
  await target.setInputFiles("#analysis-open", path);
  await target.waitForFunction(() => /^Opened|not opened|not a saved/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
  await idle(target);
  return target.textContent("#file-status");
};
await page.selectOption("#pre-scatter", "msc");
await idle(page);
await page.click('button.preset[data-from="1100"]');
await idle(page);
const before = await texts(page, ["tile-lv", "tile-rmsecv", "tile-rmsep"]);
const saved = await saveIn(page);
check("save: the file has the page's name for it", /^patworks-beer-analysis-\d{8}-\d{4}\.json$/.test(saved.name), true);
const other = await openPage(browser, origin, errors);
check("open: in a fresh browser every saved prediction matches", /: all 60 saved predictions match/.test(await openIn(other, saved.path)), true);
check("open: ... and the tiles are those of the page that saved it", await texts(other, ["tile-lv", "tile-rmsecv", "tile-rmsep"]), before);
await other.context().close();

// ---------------------------------------------------------------- blind mode
const outcomes = ["tile-rmsep", "tile-r2"];
const blind = await openPage(browser, `${origin}/?blind=1&lv=4`, errors);
check("blind: RMSECV is shown, the test results are not", [...(await texts(blind, ["tile-rmsecv"])), ...(await texts(blind, outcomes))], ["1.186", "hidden", "hidden"]);
check("blind: no RMSEP anywhere in the page's text", /0\.792/.test(await blind.textContent("body")), false);
const blindFile = await saveIn(blind);
const blindSaved = JSON.parse(await readFile(blindFile.path, "utf8"));
check("blind: a saved file says so and holds no test result", [blindSaved.blind.blind, ["rmsep", "biasTest", "r2Test"].filter((key) => key in blindSaved.results)], [true, []]);
const receiver = await openPage(browser, origin, errors);
await openIn(receiver, blindFile.path);
check("blind: opened elsewhere, the test set stays hidden", await texts(receiver, outcomes), ["hidden", "hidden"]);
await receiver.context().close();
await blind.reload();
await idle(blind);
check("blind: a reload keeps it", await texts(blind, outcomes), ["hidden", "hidden"]);
await blind.click("#reveal");
await idle(blind);
check("blind: Lock and show test results shows them, and is logged", [await texts(blind, outcomes), /: locked/.test(await blind.textContent("#blind-status"))], [["0.792", "0.895"], true]);
await blind.context().close();
await page.context().close();

// ---------------------------------------------------------------- layout
// Every number field in view: is its text wider than the field? And does the page scroll sideways?
const fields = (target) =>
  target.evaluate(() => {
    const shown = [...document.querySelectorAll('input[type="number"]')].filter((field) => field.offsetParent && field.getBoundingClientRect().width);
    return { count: shown.length, cut: shown.filter((field) => field.scrollWidth > field.clientWidth).map((field) => `${field.id} ${field.value}`), sideways: document.documentElement.scrollWidth > innerWidth };
  });
// A larger text size: on an iPad, Safari's page zoom leaves a narrower page
// (tried as one here), other browsers and settings enlarge the text alone.
const LARGE_TEXT = "body { font-size: 28px } .inline-field, .inline-field input, .inline-field select, .mon-field { font-size: 26px !important }";
for (const [width, height] of [[768, 1024], [1024, 768]]) {
  for (const path of ["", "monitor.html"]) {
    const view = path || "index.html";
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true });
    const target = await context.newPage();
    target.on("pageerror", (error) => errors.push(`${view}: ${error.message}`));
    await target.goto(`${origin}/${path}${path ? "" : `?pre=${encodeURIComponent("msc>sg(21,2,2)")}`}`);
    await target.waitForFunction((main) => (main ? document.getElementById("tile-rmsecv").textContent !== "–" && !document.body.dataset.busy : globalThis.patworksMonitor), !path, { timeout: 60000 });
    if (!path) {
      // The fields that show only with some choice, and those in closed panels.
      await target.selectOption("#pre-scatter", { value: await target.evaluate(() => [...document.getElementById("pre-scatter").options].map((o) => o.value).find((v) => /band|area/.test(v))) });
      await target.selectOption("#cv-method", "kfold");
      await idle(target);
      await target.click("#curation-form-panel summary");
      await target.click("#split-toggle");
      await target.waitForFunction(() => document.getElementById("split-test"));
    }
    const asOpened = await fields(target);
    check(`layout: ${view} at ${width} px: no number field cuts off its value, nothing scrolls sideways`, [asOpened.count >= (path ? 10 : 6), asOpened.cut, asOpened.sideways], [true, [], false]);
    const fill = () =>
      target.evaluate(() => {
        // Axis values and other real numbers: nine digits' worth. Counts: the largest the field takes (the seed's is 4294967295), or 9999.
        for (const field of document.querySelectorAll('input[type="number"]')) field.value = field.step === "any" || /^(window|range)-/.test(field.id) ? "-12500.125" : field.max || "9999";
      });
    await fill();
    const large = await fields(target);
    check(`layout: ... nor large values (-12500.125 nm, seed 4294967295, 9999 rows)`, [large.cut, large.sideways], [[], false]);
    await target.addStyleTag({ content: LARGE_TEXT });
    const enlarged = await fields(target);
    check(`layout: ... nor with the text at twice its size`, enlarged.cut, []);
    await context.close();
  }
}
{
  const context = await browser.newContext({ viewport: { width: 384, height: 512 }, hasTouch: true });
  const target = await context.newPage();
  await target.goto(origin);
  await target.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–" && !document.body.dataset.busy, null, { timeout: 60000 });
  check("layout: at half of 768 px (a page zoom of 200 %) no number field cuts off its value", (await fields(target)).cut, []);
  await context.close();
}

check("no page logged an error", errors, []);
await browser.close();
close();
if (failures) {
  console.error(`${failures} check(s) failed in ${browserName}`);
  process.exit(1);
}
console.log(`Core page checks passed in ${browserName}.`);
