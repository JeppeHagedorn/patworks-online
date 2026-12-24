#!/usr/bin/env node
// The core of the page in the browser of your choice, in two or three minutes: it
// starts, beer gives the reference numbers, an analysis saves and opens
// again, blind mode hides the test results, and the layout fits 768 and
// 1024 px, with no number field cutting off its value. tools/check_page.mjs
// and check_monitor_page.mjs check far more, in Chromium.
//
//   NODE_PATH=$(npm root -g) node tools/check_page_core.mjs [--browser=webkit] [--without-field-sizing] [--view=stages]
//
// --view=stages: the same checks with the page in stages (page_stages.mjs):
// each control is used in a stage that has it, and the fields are measured in
// every stage. What the stages have of their own is in check_stages.mjs.
//
// --without-field-sizing: the same checks with style sheets in which the
// browser does not know CSS field-sizing (Safari before 26.2). In either mode
// two rules of WebKit's that Chromium does not have are checked by themselves,
// so that a fault they cause is seen here first: a number field needs room for
// the caret beside its text, and what a select hides of the choice it shows
// counts as part of the page.
//
// (See tools/page_browser.mjs for the browsers, and for what Playwright's
// WebKit is not: Safari on an iPad.)

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { browserName, launchBrowser, root, servePage } from "./page_browser.mjs";
import { inStages } from "./page_stages.mjs";
import { applySplitCard, idle, openPage } from "./saved_analyses.mjs";
import { WIDE_LETTERS, answered, movedByResults, pressWhile } from "./presses.mjs";

let failures = 0;
const check = (what, actual, wanted) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}: ${JSON.stringify(actual)}${ok ? "" : ` (expected ${JSON.stringify(wanted)})`}`);
};

const fieldSizing = !process.argv.includes("--without-field-sizing");
const mode = `${browserName}${fieldSizing ? "" : ", without field-sizing"}${inStages ? ", in stages" : ""}`;
const { origin, close } = await servePage({ fieldSizing });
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
{
  // Decisions made after test results were seen are in the blind-mode log, however they were seen and whatever is on screen.
  const exclude = async (target) => {
    await target.evaluate(() => (document.getElementById("curation-form-panel").open = true));
    await target.selectOption("#exclude-id", "C7");
    await target.press("#exclude-id-reason", "Enter");
    await idle(target);
  };
  const entries = (target) => target.evaluate(() => [globalThis.patworksPage.logLines("curation").filter((line) => /test results had been seen/.test(line)).length, globalThis.patworksPage.logLines("blind").filter((line) => /(excluded|restored) after test results were seen/.test(line)).length]);
  // Seen without blind mode, which is switched on afterwards.
  const late = await openPage(browser, origin, errors);
  await late.check("#blind");
  await idle(late);
  check("blind: switched on after the test results were on screen: the page says so", [(await texts(late, outcomes))[0], /were on screen in this browser before/.test(await late.textContent("#blind-status"))], ["hidden", true]);
  await exclude(late);
  check("blind: ... and an exclusion is logged as decided after seeing them, in both logs", await entries(late), [1, 1]);
  await late.context().close();
  // ... also when that was before the page was opened again, blind.
  const again = await openPage(browser, origin, errors);
  await again.goto(`${origin}/?blind=1`);
  await again.waitForFunction(() => globalThis.patworksPage);
  await idle(again);
  await exclude(again);
  check("blind: ... also in a page opened blind later", await entries(again), [1, 1]);
  // No model on screen: beer, locked, is opened again after another file, and C7 and a range are excluded during its first fit.
  await again.click("#reveal");
  await idle(again);
  const openOther = async (target, { roles = true } = {}) => {
    const rows = Array.from({ length: 30 }, (_, i) => [`S${i}`, ...(roles ? [i < 22 ? "calibration" : "test"] : []), (i * 7) % 11, ...Array.from({ length: 12 }, (_, j) => Math.sin(i * 1.3 + j) + j * ((i * 7) % 11) * 0.1)].join(","));
    await target.setInputFiles("#spectra-open", { name: "other.csv", mimeType: "text/csv", buffer: Buffer.from([["id", ...(roles ? ["role"] : []), "y", ...Array.from({ length: 12 }, (_, j) => 1000 + 10 * j)].join(","), ...rows].join("\n")) });
    await target.waitForFunction(() => /^Opened other/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
    await idle(target);
  };
  await openOther(again);
  const none = await again.evaluate(async () => {
    const at = (id) => document.getElementById(id);
    // The first fit is held until the exclusion is stored: on a busy machine it could be drawn before, and the entry would then name its model.
    globalThis.patworksPage.slowWorker({ hold: true });
    at("study-beer").click();
    while (globalThis.patworksPage.numbers()) await new Promise((resolve) => setTimeout(resolve));
    at("range-from").value = "1330";
    at("range-to").value = "1400";
    at("exclude-range-button").click();
    at("reveal").click(); // (not offered now; a tap on its way when the study changed)
    for (let i = 0; i < 1000 && !globalThis.patworksPage.state().excludedRanges.length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    const seen = [globalThis.patworksPage.numbers() === null, /^Not locked: no model/.test(at("file-status").textContent)];
    globalThis.patworksPage.slowWorker();
    return seen;
  });
  await idle(again);
  check("blind: a range excluded while no model is on screen is in both logs, and in the first model drawn; Lock waits for one", [none, await entries(again), await again.evaluate(() => globalThis.patworksPage.logLines("blind").some((line) => /^no model on screen .*excluded 1330–1400 nm: variables excluded after/.test(line))), await again.evaluate(() => globalThis.patworksPage.state().excludedRanges)], [[true, true], [2, 2], true, [[1330, 1400]]]);
  // Blind mode switched off then: refused as Lock is, so that no test result is shown without its entry.
  await again.click("#reblind");
  await openOther(again);
  await again.check("#blind"); // (so that the box, which follows the study on screen, is ticked throughout)
  await idle(again);
  const off = await again.evaluate(async () => {
    document.getElementById("study-beer").click();
    while (globalThis.patworksPage.numbers()) await new Promise((resolve) => setTimeout(resolve));
    document.getElementById("blind").click();
    return [globalThis.patworksPage.numbers() === null, /^Blind mode is still on: no model/.test(document.getElementById("file-status").textContent), document.getElementById("blind").checked];
  });
  await idle(again);
  check("blind: switched off while no model is on screen: refused, and said", [off, await texts(again, outcomes)], [[true, true, true], ["hidden", "hidden"]]);
  // Another tab excludes a sample then: the first model drawn is without it (a model that contradicts the log would also be an error on the console).
  if (await again.isVisible("#reveal")) await again.click("#reveal");
  await idle(again);
  const beside = await again.context().newPage();
  await beside.goto(origin);
  await beside.waitForFunction(() => globalThis.patworksPage?.numbers());
  await idle(beside);
  await openOther(again);
  await again.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
  await again.evaluate(() => globalThis.patworksPage.slowWorker({ delay: 1500 }));
  await again.click("#study-beer");
  await again.waitForFunction(() => !globalThis.patworksPage.numbers());
  await beside.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  await beside.selectOption("#exclude-id", "C12");
  await beside.click("#exclude-id-button");
  await beside.waitForFunction(() => /^C12 excluded/.test(document.getElementById("curation-status").textContent));
  const empty = await again.evaluate(() => globalThis.patworksPage.numbers() === null);
  await again.waitForFunction(() => globalThis.patworksPage.numbers(), null, { timeout: 60000 });
  check("two tabs: a sample excluded in one while the other has no model on screen yet: its first model is without it", [empty, await again.evaluate(() => globalThis.patworksPage.numbers().excludedIds)], [true, ["C7", "C12"]]);
  await again.evaluate(() => globalThis.patworksPage.slowWorker());
  await idle(again);
  await idle(beside);
  // One decision, one entry: a double click on a range's button; then, while a third page holds the study's lock, a sample asked for in both tabs, and a range restored twice.
  const count = (target, words) => target.evaluate((text) => ["curation", "blind"].map((which) => globalThis.patworksPage.logLines(which).filter((line) => line.includes(text)).length), words);
  await again.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  await again.fill("#range-from", "1500");
  await again.fill("#range-to", "1600");
  await again.dblclick("#exclude-range-button");
  await idle(again);
  const twice = [await count(again, "1500–1600 nm excluded"), await count(again, "; excluded 1500–1600 nm: variables excluded after")];
  check("one decision, one entry: a double click on Exclude range", [twice[0][0], twice[1][1]], [1, 1]);
  const holder = await again.context().newPage();
  await holder.goto(`${origin}/sw.js`);
  await holder.evaluate(() => new Promise((held) => void navigator.locks.request("patworks-online:beer", () => (held(), new Promise((release) => (globalThis.release = release))))));
  for (const target of [again, beside]) {
    await target.evaluate(() => {
      document.getElementById("exclude-id").value = "C20";
      document.getElementById("exclude-id-button").click();
      for (let i = 0; i < 2; i++) document.querySelector('#curation-list button.restore[data-key="range:1500-1600"]').click();
    });
  }
  await holder.evaluate(() => globalThis.release());
  for (const target of [again, beside]) {
    await target.waitForFunction(() => globalThis.patworksPage.state().excluded.some((entry) => entry.id === "C20") && globalThis.patworksPage.state().excludedRanges.length === 1);
    await idle(target);
  }
  const once = async (target) => [(await count(target, "C20 excluded"))[0], (await count(target, "excluded C20: sample excluded after"))[1], (await count(target, "1500–1600 nm restored"))[0], (await count(target, "restored 1500–1600 nm: variables restored after"))[1]];
  check("one decision, one entry: a sample excluded and a range restored in two tabs at once, the range twice in each", [await once(again), await once(beside)], [[1, 1, 1, 1], [1, 1, 1, 1]]);
  await again.context().close();
  // Test results seen with other roles: a file without a test set, a split of it locked and left again.
  const split = await openPage(browser, origin, errors);
  await openOther(split, { roles: false });
  await split.click("#split-toggle");
  await split.waitForSelector("#split-test");
  await split.fill("#split-test", "8");
  await split.dispatchEvent("#split-test", "change");
  await split.click("#split-preview");
  await applySplitCard(split, { blind: true });
  await split.click("#reveal");
  await idle(split);
  await split.check("#split-confirm");
  await split.click("#split-restore");
  await split.waitForFunction(() => !globalThis.patworksPage.split().split);
  await idle(split);
  await split.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  await split.selectOption("#exclude-id", "S3");
  await split.click("#exclude-id-button");
  await idle(split);
  check("blind: a file without a test set, after the test results of a split of it were seen: an exclusion is logged as decided after that, in both logs", await entries(split), [1, 1]);
  await split.context().close();
  // Blind mode is on for an opened file, but all that is left of the tick is the hide a reload kept, or a record an earlier
  // build then wrote, without the mark that the log runs: it runs all the same.
  for (const [how, reload] of [
    ["reloaded before the tick was stored (another tab held the study's lock)", () => (document.getElementById("blind").click(), location.reload())],
    ["with the record of an earlier build", () => {
      const key = Object.keys(localStorage).find((name) => /^patworks-online:data-.*:logs:v4$/.test(name)) ?? `patworks-online:${globalThis.patworksPage.split().key}:logs:v4`;
      localStorage.setItem(key, JSON.stringify({ v: 4, schema: 4, generation: 0, version: 1, resetAt: null, audit: false, blind: true, revealed: false, blindGen: 1, exposures: [], curation: [], ...JSON.parse(localStorage.getItem(key) ?? "{}"), audit: false, blind: true, revealed: false }));
      location.reload();
    }],
  ]) {
    const left = await openPage(browser, origin, errors);
    await openOther(left);
    const holder = await left.context().newPage();
    await holder.goto(`${origin}/sw.js`);
    await holder.evaluate((name) => new Promise((held) => void navigator.locks.request(name, () => (held(), new Promise((release) => (globalThis.release = release))))), `patworks-online:${await left.evaluate(() => globalThis.patworksPage.split().key)}`);
    await Promise.all([left.waitForEvent("load"), left.evaluate(reload)]);
    await holder.evaluate(() => globalThis.release());
    await left.waitForFunction(() => globalThis.patworksPage?.numbers());
    await idle(left);
    await openOther(left);
    const hidden = await texts(left, outcomes);
    await left.click("#reveal");
    await idle(left);
    await left.evaluate(() => (document.getElementById("curation-form-panel").open = true));
    await left.selectOption("#exclude-id", "S2");
    await left.click("#exclude-id-button");
    await idle(left);
    const log = await left.evaluate(() => globalThis.patworksPage.logLines("blind").map((line) => /: (locked|sample excluded after test results were seen|seen after locking),/.exec(line)?.[1] ?? line));
    check(`blind: an opened file, ${how}: hidden, and once locked every decision and model is logged`, [hidden, await left.isVisible("#blind-status"), log], [["hidden", "hidden"], true, ["locked", "sample excluded after test results were seen", "seen after locking"]]);
    await left.context().close();
  }
  // Two tabs apply a split at the same moment: one does, once, and the other is told.
  for (const [what, sizes] of [["the same split", [8, 8]], ["two splits", [8, 9]]]) {
    const first = await openPage(browser, `${origin}/?lv=4`, errors);
    const second = await first.context().newPage();
    await second.goto(`${origin}/?lv=4`);
    await second.waitForFunction(() => globalThis.patworksPage?.numbers());
    await idle(second);
    const tabs = [first, second];
    for (const [i, target] of tabs.entries()) {
      await target.click("#split-toggle");
      await target.waitForSelector("#split-test");
      await target.check("#split-replace");
      await target.fill("#split-test", String(sizes[i]));
      await target.dispatchEvent("#split-test", "change");
      await target.click("#split-preview");
      await target.waitForSelector("#split-apply:not([hidden])");
      await target.check("#split-confirm");
    }
    const holder = await first.context().newPage();
    await holder.goto(`${origin}/sw.js`);
    // (Held up, as by another tab's write, so that both have asked before either is done.)
    await holder.evaluate((names) => Promise.all(names.map((name) => new Promise((held) => void navigator.locks.request(name, () => (held(), new Promise((release) => (globalThis.release ??= []).push(release))))))), ["patworks-online:beer:split"]);
    for (const target of tabs) await target.evaluate(() => document.getElementById("split-apply").click());
    await first.waitForTimeout(300);
    await holder.evaluate(() => globalThis.release.forEach((release) => release()));
    for (const target of tabs) {
      await target.waitForFunction(() => /^(Split|Not) applied/.test(document.getElementById("split-status").textContent), null, { timeout: 60000 });
      await idle(target);
    }
    const said = await Promise.all(tabs.map((target) => target.textContent("#split-status")));
    const stored = await first.evaluate(() => Object.entries(localStorage).filter(([key]) => /~split-.*:logs:v4$/.test(key)).map(([, raw]) => JSON.parse(raw)).map(({ curation, exposures }) => [curation.length, exposures.length]));
    check(`split: ${what} applied in two tabs at once: one is, logged once, and the other tab says why not`, [said.filter((text) => text.startsWith("Split applied")).length, said.filter((text) => /changed in another tab/.test(text)).length, stored], [1, 1, [[1, 1]]]);
    await first.context().close();
  }
  // Something is to be stored for the study on screen, but its log is held up (as by another tab), and beer is opened meanwhile:
  // nothing of it is stored, least of all in beer's log, and the page says so.
  const away = await openPage(browser, `${origin}/?lv=2`, errors);
  await openOther(away);
  const own = await away.evaluate(() => globalThis.patworksPage.split().key);
  const propose = async (size) => {
    if (!(await away.isVisible("#split-test"))) await away.click("#split-toggle");
    await away.waitForSelector("#split-test");
    if (await away.isVisible("#split-replace")) await away.check("#split-replace");
    await away.fill("#split-test", String(size));
    await away.dispatchEvent("#split-test", "change");
    await away.click("#split-preview");
    await away.waitForSelector("#split-apply:not([hidden])");
    if (await away.isVisible("#split-confirm")) await away.check("#split-confirm");
  };
  await propose(6);
  await away.click("#split-apply");
  await away.waitForFunction(() => globalThis.patworksPage.split().split);
  await idle(away);
  if (await away.isVisible("#reveal")) await away.click("#reveal");
  await idle(away);
  const inUse = await away.evaluate(() => globalThis.patworksPage.split().key);
  const records = () => away.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => /:logs:v4$/.test(key)).map(([key, raw]) => [key, JSON.parse(raw)]).map(([key, { curation, exposures }]) => [key, [...curation, ...exposures].map((entry) => entry.action ?? entry.how)]).filter(([, log]) => log.length)));
  const keeper = await away.context().newPage();
  await keeper.goto(`${origin}/sw.js`);
  const heldUp = async (name, act, said) => {
    await keeper.evaluate((lock) => new Promise((held) => void navigator.locks.request(`patworks-online:${lock}`, () => (held(), new Promise((release) => (globalThis.release = release))))), name);
    await act();
    await away.waitForTimeout(200);
    await away.evaluate(() => document.getElementById("study-beer").click());
    await away.waitForTimeout(200);
    await keeper.evaluate(() => globalThis.release());
    await away.waitForFunction(() => globalThis.patworksPage.split().key === "beer" && globalThis.patworksPage.numbers(), null, { timeout: 15000 }).catch(() => {});
    await idle(away);
    return away.textContent(said);
  };
  for (const [what, lock, act, said] of [
    ["the file's roles restored", `${own}:split`, () => away.check("#split-confirm").then(() => away.click("#split-restore")), "#split-status"],
    ["another split applied", `${own}:split`, () => propose(7).then(() => away.click("#split-apply")), "#split-status"],
    ["another split applied (the log of the one in use held)", inUse, () => propose(7).then(() => away.click("#split-apply")), "#split-status"],
    ["a sample excluded", inUse, () => away.evaluate(() => { document.getElementById("exclude-id").value = [...document.getElementById("exclude-id").options].at(-1).value; document.getElementById("exclude-id-button").click(); }), "#curation-status"],
  ]) {
    if ((await away.evaluate(() => globalThis.patworksPage.split().key)) !== inUse) await openOther(away);
    const earlier = [await away.evaluate(() => globalThis.patworksPage.split().key), await records()];
    const message = await heldUp(lock, act, said);
    check(`two studies: ${what}, and beer opened before it could be stored: nothing is, and the page says so`, [earlier[0], JSON.stringify(await records()) === JSON.stringify(earlier[1]), Object.keys(await records()).includes("patworks-online:beer:logs:v4"), /^Not (restored|applied|recorded).*another study was opened before it could be stored/.test(message) || message], [inUse, true, false, true]);
    if (JSON.stringify(await records()) !== JSON.stringify(earlier[1])) break; // (the next ones start from these logs)
  }
  await away.context().close();
  // A saved analysis opens, and beer is asked for during its fit: beer comes once the file is open, and what the file brings is in its own study.
  const sender = await openPage(browser, origin, errors);
  await openOther(sender);
  await sender.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  await sender.selectOption("#exclude-id", "S3");
  await sender.click("#exclude-id-button");
  await idle(sender);
  const brought = await saveIn(sender);
  const taker = await openPage(browser, origin, errors);
  await openOther(taker);
  await taker.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
  await taker.evaluate(() => globalThis.patworksPage.slowWorker({ delay: 700 }));
  await taker.setInputFiles("#analysis-open", brought.path);
  await taker.waitForFunction(() => document.body.dataset.busy && globalThis.patworksPage.state().excluded.length);
  await taker.evaluate(() => document.getElementById("study-beer").click());
  await taker.waitForFunction(() => globalThis.patworksPage.split().key === "beer" && globalThis.patworksPage.numbers(), null, { timeout: 60000 });
  await taker.evaluate(() => globalThis.patworksPage.slowWorker());
  await idle(taker);
  const logs = await taker.evaluate(() => ["beer", "csv-"].map((start) => Object.entries(localStorage).filter(([key]) => key.startsWith(`patworks-online:${start}`) && key.endsWith(":logs:v4")).flatMap(([, raw]) => JSON.parse(raw).curation.map((entry) => entry.id))));
  check("two studies: beer asked for while a saved analysis of another study opens: the exclusions of the file are in that study's log, and not in beer's", [logs[0], logs[1].length > 0 && logs[1].every((id) => id === "S3"), await taker.evaluate(() => globalThis.patworksPage.numbers().excludedIds)], [[], true, []]);
  await taker.context().close();
  await sender.context().close();
}
await page.context().close();

// ---------------------------------------------------------------- layout
const atRest = (target) => target.waitForFunction(() => !document.body.dataset.busy, null, { timeout: 60000 });
// Until every number field left has the width of its value: 300 ms later (fitNumberFields), or more on a busy machine. One that never takes it fails here.
let limit = 20000; // (once one has not, the others need not be waited for as long)
const fitted = async (target) => {
  const late = () => {
    const wrong = ({ style, value, validity }) => style.width || (!validity.badInput && Number(style.getPropertyValue("--fit")) !== value.length);
    return [...document.querySelectorAll('input[type="number"]')].filter((field) => field.offsetWidth && field !== document.activeElement && wrong(field)).map((field) => field.id);
  };
  await target.waitForFunction(`!(${late})().length`, null, { timeout: limit }).catch(() => {});
  const never = await target.evaluate(late);
  if (never.length) {
    limit = 1000;
    check("fields: each takes the width of its value once it is left", never, []);
  }
};
// Every number field in view: is its text wider than the field? And does the page scroll sideways? (In stages: those of each stage.)
const fields = (target) =>
  target.evaluate(() => {
    const measure = () => {
      const shown = [...document.querySelectorAll('input[type="number"]')].filter((field) => field.offsetParent && field.getBoundingClientRect().width);
      // With 2 px less inside than it has: the caret takes one in WebKit.
      const withLess = (field) => {
        const { cssText } = field.style;
        const width = `${field.getBoundingClientRect().width}px`;
        const padding = parseFloat(getComputedStyle(field).paddingRight);
        for (const [name, value] of [["field-sizing", "fixed"], ["width", width], ["min-width", width], ["max-width", width], ["padding-right", `${padding + 2}px`]]) field.style.setProperty(name, value, "important");
        const cut = field.scrollWidth > field.clientWidth;
        field.style.cssText = cssText;
        return cut;
      };
      const pen = document.createElement("canvas").getContext("2d");
      const hides = (select) => {
        const style = getComputedStyle(select);
        pen.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        pen.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
        return pen.measureText(select.selectedOptions[0]?.text ?? "").width > select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      };
      const selects = [...document.querySelectorAll("select")].filter((select) => select.offsetParent && select.getBoundingClientRect().width);
      return { tight: shown.filter(withLess).map((field) => `${field.id} ${field.value}`), hidden: selects.filter(hides).map((select) => select.id), shown: shown.map((field) => field.id), cut: shown.filter((field) => field.scrollWidth > field.clientWidth).map((field) => `${field.id} ${field.value}`), sideways: document.documentElement.scrollWidth > innerWidth };
    };
    const all = globalThis.staged ? globalThis.staged.inEach(measure) : [measure()];
    const each = (what) => [...new Set(all.flatMap((one) => one[what]))];
    return { tight: each("tight"), hidden: each("hidden"), count: each("shown").length, cut: each("cut"), sideways: all.some((one) => one.sideways) };
  });
/** How far down the buttons that exclude stand, wherever the page is scrolled to. (In stages, beside the plot: in the column of the settings, which scrolls by itself.) */
const excludeAt = async (target, ids = ["exclude-id-button"]) => {
  if (inStages) await target.evaluate(() => globalThis.staged.go("model")); // (always the same stage: the one with the tiles, which say more or less with each result)
  return target.evaluate((list) => {
    const side = document.querySelector(".side");
    const top = getComputedStyle(side).position === "fixed" ? side.getBoundingClientRect().y - side.scrollTop : document.querySelector("main").getBoundingClientRect().y;
    return list.map((id) => Math.round(document.getElementById(id).getBoundingClientRect().y - top));
  }, ids);
};
/** What makes the page scroll sideways, for the log: what ends past the right edge, and the innermost element without which it would not scroll (WebKit also counts what is clipped). */
const culprits = (target) =>
  target.evaluate(() => {
    const scrolls = () => document.documentElement.scrollWidth > innerWidth;
    const name = (node) => `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ""}${typeof node.className === "string" && node.className ? `.${node.className.trim().replace(/\s+/g, ".")}` : ""}`;
    const past = [...document.body.querySelectorAll("*")].filter((node) => node.getBoundingClientRect().right > innerWidth && !node.closest(".table-scroll")).map((node) => `${name(node)} to ${Math.round(node.getBoundingClientRect().right)} px`);
    const without = (node) => {
      const { cssText } = node.style;
      node.style.setProperty("display", "none", "important");
      const still = scrolls();
      node.style.cssText = cssText;
      return !still;
    };
    let inner = document.body;
    for (let next = inner; next; next = [...inner.children].find(without)) inner = next;
    return `scroll width ${document.documentElement.scrollWidth} px of ${innerWidth}; past the edge: ${past.slice(0, 12).join(", ") || "nothing"}; innermost cause: ${name(inner)}`;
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
    await target.waitForFunction((main) => (main ? document.getElementById("tile-rmsecv").textContent !== "–" && !document.body.dataset.busy : globalThis.patworksMonitor && !/^Starting/.test(document.getElementById("engine").textContent)), !path, { timeout: 60000 });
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
    // The line about the offline copy comes after the start: nothing may move for it (a tap on its way would miss its button).
    const moved = await target.evaluate(() => {
      const line = document.getElementById("offline-status");
      const { textContent } = line;
      const below = ["", "Offline copy of this build saved in this Home Screen app, 12/23/26, 10:55 AM."].map((text) => ((line.textContent = text), document.querySelector("main").getBoundingClientRect().y));
      line.textContent = textContent;
      return below[1] - below[0];
    });
    check(`layout: ${view} at ${width} px: nothing moves when the line about the offline copy comes`, moved, 0);
    check(`layout: ${view} at ${width} px: no number field cuts off its value, nothing scrolls sideways`, [asOpened.count >= (path ? 10 : 6), asOpened.cut, asOpened.sideways], [true, [], false]);
    if (asOpened.sideways) console.log(`     ${await culprits(target)}`);
    check("layout: ... each has 2 px to spare for the caret, and every select shows its choice whole", [asOpened.tight, asOpened.hidden], [[], []]);
    await target.evaluate((css) => document.head.append(Object.assign(document.createElement("style"), { id: "wide-letters", textContent: css })), WIDE_LETTERS);
    const wideLetters = (on) => target.evaluate((yes) => void (document.getElementById("wide-letters").media = yes ? "" : "not all"), on);
    const wide = await fields(target);
    check("layout: ... also with letters 10 % wider", [wide.cut, wide.tight, wide.hidden, wide.sideways], [[], [], [], false]);
    await wideLetters(false);
    const fill = () =>
      target.evaluate(() => {
        // Axis values and other real numbers: nine digits' worth. Counts: the largest the field takes (the seed's is 4294967295), or 9999.
        for (const field of document.querySelectorAll('input[type="number"]')) field.value = field.step === "any" || /^(window|range)-/.test(field.id) ? "-12500.125" : field.max || "9999";
      });
    await fill();
    const large = await fields(target);
    check(`layout: ... nor large values (-12500.125 nm, seed 4294967295, 9999 rows)`, [large.cut, large.sideways], [[], false]);
    if (large.sideways) console.log(`     ${await culprits(target)}`);
    await wideLetters(true);
    const wideLarge = await fields(target);
    check("layout: ... these with 2 px to spare, also with letters 10 % wider", [large.tight, wideLarge.cut, wideLarge.tight, wideLarge.sideways], [[], [], [], false]);
    await wideLetters(false);
    await target.addStyleTag({ content: LARGE_TEXT });
    const enlarged = await fields(target);
    check(`layout: ... nor with the text at twice its size`, enlarged.cut, []);
    check("layout: ... there too with 2 px to spare", enlarged.tight, []);
    // What a select hides must not widen the page (WebKit; seen in Chromium only as this property).
    check("layout: ... every select contains its layout", await target.evaluate(() => [...document.querySelectorAll("select")].filter((select) => !/layout|content|strict/.test(getComputedStyle(select).contain)).map((select) => select.id)), []);
    await context.close();
  }
}
{
  // Typing: the field stays where and as wide as it is; it takes its value's width afterwards.
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true });
  const target = await context.newPage();
  await target.goto(origin);
  await target.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–" && !document.body.dataset.busy, null, { timeout: 60000 });
  check("fields: the browser sizes them itself as this mode has it", await target.evaluate(() => CSS.supports("field-sizing", "content") && getComputedStyle(document.getElementById("cv-seed")).fieldSizing === "content"), fieldSizing && (await target.evaluate(() => CSS.supports("field-sizing", "content"))));
  const box = () =>
    target.evaluate(() => {
      const [field, form] = ["cv-seed", "controls"].map((id) => document.getElementById(id).getBoundingClientRect());
      return [field.x - form.x, field.y - form.y, field.width].map(Math.round);
    });
  const settled = () => target.waitForTimeout(400); // longer than the 300 ms of fitNumberFields
  await target.selectOption("#cv-method", "kfold"); // shows the seed
  await idle(target);
  const start = await box();
  await target.focus("#cv-seed");
  await target.keyboard.press("End");
  for (let i = 0; i < 4; i++) await target.keyboard.press("Backspace");
  await target.keyboard.type("4294967295");
  await settled();
  const typed = await box();
  check("fields: one being typed in does not move and keeps its width", [start[2] > 40, typed], [true, start]);
  await target.keyboard.press("Enter");
  const entered = await fields(target);
  check("fields: ... and shows a long value whole once it is entered", [entered.cut, entered.tight, await target.inputValue("#cv-seed")], [[], [], "4294967295"]);
  const long = await box();
  for (let i = 0; i < 8; i++) await target.keyboard.press("Backspace");
  await settled();
  check("fields: ... keeps that width while it is shortened", await box(), long);
  // Left, and at once back in it: Enter still shows the value whole.
  await target.evaluate(() => {
    document.activeElement.blur();
    document.getElementById("cv-seed").focus();
  });
  await target.keyboard.press("ControlOrMeta+A");
  await target.keyboard.type("4294967295");
  await target.keyboard.press("Enter");
  check("fields: ... whole again on Enter right after coming back to it", (await fields(target)).cut, []);
  await target.keyboard.press("ControlOrMeta+A");
  await target.keyboard.type("42");
  await target.evaluate(() => document.activeElement.blur());
  await target.waitForFunction((width) => Math.round(document.getElementById("cv-seed").getBoundingClientRect().width) < width, long[2], { timeout: 20000 }).catch(() => {});
  check("fields: ... and is narrow again when it is left", (await box())[2] < long[2], true);
  const added = await target.evaluate(async () => {
    const row = document.createElement("p");
    row.innerHTML = '<input type="number" id="added-later" step="any" value="-12500.125">';
    document.getElementById("controls").append(row);
    await new Promise((resolve) => setTimeout(resolve));
    return document.getElementById("added-later").style.getPropertyValue("--fit");
  });
  const later = await fields(target);
  check("fields: one added later is fitted too", [added, later.cut, later.tight], ["10", [], []]);
  await context.close();
}
// Every number field of both views, at iPad widths, also with letters 10 % wider: a long value is typed, and nothing may
// move for it: neither the field, nor another field, a select or a button. (What the page itself does with a value once a
// field is left is held back, so that a message of its own does not count.)
for (const path of ["", "monitor.html"]) {
  const context = await browser.newContext({ viewport: { width: 1024, height: 1000 }, hasTouch: true });
  const target = await context.newPage();
  await target.goto(`${origin}/${path}${path ? "" : `?pre=${encodeURIComponent("msc>sg(21,2,2)")}`}`);
  await target.waitForFunction((main) => (main ? document.getElementById("tile-rmsecv").textContent !== "–" && !document.body.dataset.busy : globalThis.patworksMonitor), !path, { timeout: 60000 });
  // Panels open, and the fields that show only with some choice; those of a second choice in a second round.
  const second = [["#pre-scatter", "peak"], ["#transfer-method", "SpectralSpaceTransform"]];
  if (!path) {
    await target.selectOption("#pre-scatter", "band");
    await target.selectOption("#cv-method", "kfold");
    await target.click("#split-toggle");
    await target.waitForFunction(() => document.getElementById("split-test"));
    await target.check("#split-replace");
    await target.selectOption("#split-space", "scores");
  }
  await target.evaluate(() => document.querySelectorAll("details").forEach((panel) => (panel.open = true)));
  if (!path) await target.selectOption("#transfer-std-mode", "ks"); // (the card's module comes with its panel)
  await atRest(target);
  await target.evaluate((css) => {
    document.addEventListener("change", (event) => event.target.type === "number" && event.stopImmediatePropagation(), true);
    document.head.append(Object.assign(document.createElement("style"), { id: "wide-letters", media: "not all", textContent: css }));
    const watched = () => [...document.querySelectorAll('input[type="number"], select, button')].filter((node) => node.offsetParent);
    const places = () => watched().map((node) => [node.id || node.textContent.trim().slice(0, 30), node.getBoundingClientRect(), scrollX, scrollY]).map(([name, box, x, y]) => [name, box.x + x, box.y + y]);
    globalThis.typing = {
      begin(id) {
        const field = document.getElementById(id);
        field.scrollIntoView({ block: "center" });
        field.focus();
        field.select();
        this.at = [places(), field.getBoundingClientRect().width];
      },
      moved(id) {
        const [before, width] = this.at;
        const after = places();
        const list = after.filter(([, x, y], i) => Math.abs(x - before[i]?.[1]) > 0.5 || Math.abs(y - before[i]?.[2]) > 0.5).map(([name]) => name);
        if (Math.abs(document.getElementById(id).getBoundingClientRect().width - width) > 0.5) list.unshift("its width");
        return list.length ? `${id}: ${list.slice(0, 4).join(", ")}` : null;
      },
    };
  }, WIDE_LETTERS);
  const typedInto = new Set();
  const moved = [];
  const sweep = async (ids, sizes) => {
    // (Cards that compute by themselves after a fit still grow for a moment.)
    await target.evaluate(async () => {
      for (let still = 0, height = 0; still < 10; ) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        still = document.body.scrollHeight === height ? still + 1 : 0;
        height = document.body.scrollHeight;
      }
    });
    const values = await target.evaluate((list) => list.map((id) => document.getElementById(id).value), ids);
    for (const width of sizes) {
      for (const wider of [false, true]) {
        await target.setViewportSize({ width, height: 1000 });
        await target.evaluate((on) => void (document.getElementById("wide-letters").media = on ? "" : "not all"), wider);
        // (In stages the header is fixed from 901 px, and what stands under it takes its new height with the next frame: before it is on screen, but a check can be quicker.)
        if (inStages) await target.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
        for (const id of ids) {
          await target.evaluate((name) => globalThis.typing.begin(name), id);
          await target.keyboard.type(id === "cv-seed" ? "4294967295" : "-12500.125");
          const what = await target.evaluate((name) => globalThis.typing.moved(name), id);
          if (what) moved.push(`${width} px${wider ? ", wider letters" : ""}: ${what}`);
          typedInto.add(id);
        }
        // Left, the values as they were, each with its width: as found for the next.
        await target.evaluate(([list, was]) => {
          document.activeElement.blur();
          list.forEach((id, i) => (document.getElementById(id).value = was[i]));
        }, [ids, values]);
        await fitted(target);
      }
    }
  };
  const inView = () => target.evaluate(() => [...document.querySelectorAll('input[type="number"]')].filter((field) => field.offsetParent && !field.disabled).map((field) => field.id));
  /** Every field not typed into yet that is on screen, in stages in each of them. */
  const sweepAll = async () => {
    const stages = inStages && !path ? await target.evaluate(() => globalThis.staged.inEach(() => document.documentElement.dataset.stage)) : [null];
    for (const stage of stages) {
      if (stage) await target.evaluate((name) => globalThis.staged.go(name), stage);
      const ids = (await inView()).filter((id) => !typedInto.has(id));
      if (ids.length) await sweep(ids, SIZES);
    }
  };
  const SIZES = [744, 768, 820, 1024];
  await target.evaluate(() => document.querySelectorAll('input[type="number"]').forEach((field) => (field.disabled = false)));
  await sweepAll();
  if (!path) {
    for (const [select, value] of second) await target.selectOption(select, value);
    await atRest(target);
    await sweepAll();
  }
  const all = await target.evaluate(() => [...document.querySelectorAll('input[type="number"]')].map((field) => field.id));
  check(`fields: ${path || "index.html"}: a long value typed into each of its ${all.length} number fields moves nothing, at ${SIZES.join(", ")} px, also with letters 10 % wider`, [all.filter((id) => !typedInto.has(id)), moved.length, moved.slice(0, 12)], [[], 0, []]);
  await context.close();
}
{
  // The times of a fit have more or fewer digits than the last one's: the line that gives them keeps its height, as a result can come while a button is pressed.
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true });
  const target = await context.newPage();
  await target.goto(origin);
  await target.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–" && !document.body.dataset.busy, null, { timeout: 60000 });
  const jumps = [];
  for (const wider of ["", WIDE_LETTERS]) {
    if (wider) await target.addStyleTag({ content: wider });
    for (const width of [320, 375, 390, 430, 507, 639, 744, 768, 820, 834, 900, 970, 1010, 1011, 1024]) {
      await target.setViewportSize({ width, height: 1000 });
      const lines = await target.evaluate(() => {
        const line = document.getElementById("offline-status");
        const { textContent } = line;
        const tops = ["", "Offline copy of this build saved in this Home Screen app, 12/23/26, 10:55 AM."].map((text) => ((line.textContent = text), document.querySelector("main").getBoundingClientRect().y));
        line.textContent = textContent;
        return tops;
      });
      if (new Set(lines).size > 1) jumps.push([width, wider ? "wide letters" : "", "offline copy", lines]);
      const tops = await target.evaluate(() => {
        const line = document.getElementById("engine");
        const { textContent } = line;
        const times = [...textContent.matchAll(/\d+\.\d(?= ms|, P| ·)/g)].length;
        const tops = ["9.9", "41.6", "999.9", "12345.6"].map((ms) => ((line.textContent = textContent.replace(/\d+\.\d(?= ms|, P| ·)/g, ms)), document.querySelector("main").getBoundingClientRect().y));
        line.textContent = textContent;
        return times >= 4 ? tops : `${times} times in "${textContent}"`;
      });
      if (new Set(tops).size > 1) jumps.push([width, wider ? "wide letters" : "", tops]);
    }
  }
  check("layout: nothing moves when a fit's times have more or fewer digits, or the line about the offline copy comes, from 320 to 1024 px, also with letters 10 % wider", jumps, []);
  await context.close();
}
{
  // Once locked, every new model adds an entry to the log above the buttons that exclude, and the notes of the tiles wrap or
  // not by the design's name and an error's digits. No result may move those buttons: one that comes during a press takes its click.
  const target = await openPage(browser, `${origin}/?blind=1&lv=4`, errors);
  await target.click("#reveal");
  await idle(target);
  await target.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
  await target.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  const WIDTHS = [320, 375, 507, 639, 694, 744, 768, 820, 1024, 1194];
  const places = new Map();
  /** `of`: the change whose places are compared with each other ("": with those of all changes). */
  const measure = async (of) => {
    for (const wider of [false, true]) {
      const style = wider ? await target.addStyleTag({ content: WIDE_LETTERS }) : null;
      for (const width of wider ? WIDTHS.filter((w) => w >= 744) : WIDTHS) {
        await target.setViewportSize({ width, height: 1000 });
        const summary = await target.evaluate(() => document.getElementById("prep-summary").offsetHeight);
        const y = (await excludeAt(target, ["exclude-id-button", "exclude-range-button"])).map((at) => at - summary).join();
        const key = `${of}${width}${wider ? ", wide letters" : ""}`;
        places.set(key, (places.get(key) ?? new Set()).add(y));
      }
      await style?.evaluate((node) => node.remove());
    }
  };
  for (const [select, value] of [["#lv", "4"], ["#lv", "1"], ["#lv", "10"], ["#cv-method", "contiguous"], ["#cv-method", "loo"], ["#model", "pcr"], ["#lv", "auto"]]) {
    // In stages the plot stands above the buttons where the page is narrow, and its title is that of the model chosen: a press on
    // the model may move them, its result may not. So the two places are before and after the result of the same change.
    const of = inStages ? `${select} ${value}, ` : "";
    if (inStages) await target.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
    await target.selectOption(select, value);
    if (inStages) {
      await measure(of);
      await target.evaluate(() => globalThis.patworksPage.slowWorker());
    }
    await idle(target);
    await measure(of);
  }
  check(`layout: no result moves the buttons that exclude, once locked, from ${WIDTHS[0]} to ${WIDTHS.at(-1)} px (iPad widths also with letters 10 % wider)`, [...places].filter(([, ys]) => ys.size > 1).map(([key, ys]) => [key, ...ys]), []);
  check("layout: ... and the log shows its latest entry", await target.evaluate(() => { const list = document.getElementById("blind-log-list"); const last = list.lastElementChild.getBoundingClientRect(); const box = list.getBoundingClientRect(); return [list.children.length >= 6, last.bottom <= box.bottom + 1]; }), [true, true]);
  for (const width of [768, 1024]) {
    const id = width === 768 ? "C7" : "C8";
    await target.setViewportSize({ width, height: 1000 });
    await target.selectOption("#exclude-id", id);
    await target.evaluate(() => {
      globalThis.patworksPage.slowWorker({ hold: true });
      globalThis.asked = [globalThis.patworksPage.engine().posted, globalThis.patworksPage.logLines("blind").length];
      const lv = document.getElementById("lv");
      lv.value = lv.value === "3" ? "2" : "3";
      lv.dispatchEvent(new Event("change", { bubbles: true }));
    });
    let during;
    const pressed = await pressWhile(target, "#exclude-id-button", async () => {
      await target.evaluate(() => globalThis.patworksPage.slowWorker());
      await answered(target, await target.evaluate(() => globalThis.asked[0]));
      await target.waitForTimeout(250);
      during = await target.evaluate(() => globalThis.patworksPage.logLines("blind").length === globalThis.asked[1]);
    });
    await idle(target);
    check(`layout: at ${width} px, once locked: Exclude sample pressed while a result comes gets its click, with the result on screen by then, and nothing before`, [pressed, during, await target.evaluate((id) => globalThis.patworksPage.state().excluded.some((entry) => entry.id === id), id)], [[true, 0, 1], true, true]);
  }
  await target.context().close();
}
{
  // The same in a study with batches (three of them, for the longest note of the van der Voet rule), in one given batches in the page (also one that was locked with them and opened again) and in one of class labels,
  // whose tiles say more: the buttons that exclude stay where they are once a fit is asked for, whatever its result says.
  const target = await openPage(browser, `${origin}/?lv=4`, errors);
  await target.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
  const beer = await target.evaluate(async () => {
    const { ids, roles, y, X, axis, cols } = await (await import("./patworks.js")).datasets.load("beer");
    return { ids, roles, y: [...y], rows: ids.map((_, i) => [...X.slice(i * cols, (i + 1) * cols)].filter((_, j) => j % 6 === 0)), axis: [...axis].filter((_, j) => j % 6 === 0) };
  });
  const table = (names, columns) => [["id", "role", ...names, ...beer.axis].join(","), ...beer.ids.map((id, i) => [id, beer.roles[i], ...columns(i), ...beer.rows[i]].join(","))].join("\n");
  const studies = {
    batches: table(["batch", "extract"], (i) => [beer.roles[i] === "test" ? `F${i % 2}` : "ABC"[i % 3], beer.y[i]]),
    given: table(["extract"], (i) => [beer.y[i]]),
    reopened: table(["plato"], (i) => [beer.y[i]]),
    classes: table(["class"], (i) => [beer.y[i] > 12 ? "strong" : beer.y[i] > 9 ? "medium" : "light"]),
  };
  const REASON = "all of one tank, and filled in the same week by the same people, so that no row differs from another by its batch";
  const steps = {
    batches: [["#lv", "auto"], ["#lv", "1"], ["#lv", "vandervoet"], ["#cv-method", "contiguous"], ["#cv-method", "kfold"], ["#cv-method", "loo"], ["#batch-unit", "mean"], ["#batch-unit", "row"], ["#model", "pcr"], ["#exclude-id", "C12"]],
    // Batches given in the page: the line about them comes with the first result that has them; then others, divided for a reason, and taken away.
    given: [["runs", "4"], ["runs", "6, 2, 4, 4, 4, 4, 4, 4, 4, 4, 20"], ["#cv-method", "contiguous"], ["reason", REASON], ["#exclude-id", "C12"], ["#batch-source", "read"]],
    // Only its result says whether the test results of a model were seen here: given the same batches again, they were, and are shown; with other components they are held back, with why in the blind mode box.
    reopened: [["runs", "4"], ["#lv", "2"], ["#lv", "3"], ["#lv", "4"]],
    classes: [["#lv", "1"], ["#lv", "auto"], ["#cv-method", "contiguous"], ["#cv-method", "kfold"], ["#cv-method", "loo"], ["#exclude-id", "C12"]],
  };
  const WIDTHS = [375, 507, 639, 694, 744, 768, 820, 834, 1024, 1112, 1194, 1366];
  for (const [kind, text] of Object.entries(studies)) {
    const open = async () => {
      await target.setInputFiles("#spectra-open", { name: `${kind}.csv`, mimeType: "text/csv", buffer: Buffer.from(text) });
      await target.waitForFunction((name) => document.getElementById("file-status").textContent.startsWith(`Opened ${name}`), kind, { timeout: 60000 });
      await idle(target);
      await target.evaluate(() => (document.getElementById("curation-form-panel").open = true));
    };
    await open();
    for (const [width, first, then] of [[744, "C7", "C8"], [1112, "C9", "C10"]]) {
      // Two samples one after the other: the first one's result comes while the button is pressed for the second.
      await target.setViewportSize({ width, height: 1000 });
      await target.evaluate(() => (globalThis.patworksPage.slowWorker({ hold: true }), document.getElementById("exclude-id-button").scrollIntoView({ block: "center" })));
      const { posted } = await target.evaluate(() => globalThis.patworksPage.engine());
      await target.selectOption("#exclude-id", first);
      await target.click("#exclude-id-button");
      await target.waitForFunction((id) => globalThis.patworksPage.state().excluded.some((entry) => entry.id === id), first);
      await target.selectOption("#exclude-id", then);
      const pressed = await pressWhile(target, "#exclude-id-button", async () => {
        await target.evaluate(() => globalThis.patworksPage.slowWorker());
        await answered(target, posted);
      });
      await idle(target);
      check(`layout: a study of ${kind} at ${width} px: a sample excluded while the result without another one comes, which is drawn with the click, not before`, [pressed, ...(await target.evaluate((ids) => ids.map((id) => globalThis.patworksPage.state().excluded.some((entry) => entry.id === id)), [first, then]))], [[true, 0, 1], true, true]);
    }
    const places = async (wider) => {
      const style = wider ? await target.addStyleTag({ content: WIDE_LETTERS }) : null;
      const at = [];
      for (const width of WIDTHS) {
        await target.setViewportSize({ width, height: 1000 });
        at.push(...(await excludeAt(target)));
      }
      await style?.evaluate((node) => node.remove());
      return at;
    };
    const giveRuns = async (value) => {
      if (await target.isVisible("#batch-offer")) await target.click("#batch-offer");
      await target.selectOption("#batch-source", "runs");
      await target.fill("#batch-given", value);
      await target.press("#batch-given", "Enter");
      await target.click("#batch-apply");
    };
    if (kind === "reopened") {
      await giveRuns("4");
      await idle(target);
      await target.setChecked("#blind", true);
      await target.click("#reveal");
      await idle(target);
      await target.click("#study-beer");
      await idle(target);
      await target.evaluate(() => (document.getElementById("file-status").textContent = ""));
      await open();
    }
    const moved = [];
    const again = new Set();
    for (const [select, value] of steps[kind]) {
      // The place once the fit is asked for (its result is held back until it is measured), then with its result.
      await target.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
      if (select === "runs") await giveRuns(value);
      else if (select === "reason") {
        await target.setChecked("#batch-whole", false);
        await target.waitForSelector("#batch-refusal:not([hidden])");
        await target.fill("#batch-reason", value);
        await target.click("#batch-anyway");
        await target.waitForSelector("#batch-refusal", { state: "hidden" });
      } else await target.selectOption(select, value);
      if (select === "#exclude-id") {
        await target.click("#exclude-id-button");
        await target.waitForFunction((id) => globalThis.patworksPage.state().excluded.some((entry) => entry.id === id), value);
      }
      const asked = [await places(false), await places(true)];
      const waiting = await target.evaluate(() => Boolean(document.body.dataset.busy));
      await target.evaluate(() => globalThis.patworksPage.slowWorker());
      await idle(target);
      const come = [await places(false), await places(true)];
      if (kind === "reopened") again.add(await target.evaluate(() => [/This is not the model locked here|Models whose test results were not seen here stay hidden/.exec(document.getElementById("blind-status").textContent)?.[0], /\d/.test(document.getElementById("tile-rmsep").textContent), getComputedStyle(document.getElementById("reveal")).visibility].join()));
      if (!waiting) moved.push([select, value, "no fit was under way"]);
      come.forEach((list, wide) => list.forEach((y, i) => y !== asked[wide][i] && moved.push([`${select} ${value}`, `${WIDTHS[i]} px${wide ? ", wide letters" : ""}`, asked[wide][i], y])));
    }
    if (kind === "reopened") check("(locked with given batches, opened again and given them: the test results shown, or held back with why and a button to lock)", [...again].sort(), ["Models whose test results were not seen here stay hidden,true,hidden", "This is not the model locked here,false,visible"]);
    check(`layout: a study of ${kind}: no result moves the buttons that exclude, from ${WIDTHS[0]} to ${WIDTHS.at(-1)} px, also with letters 10 % wider`, moved, []);
  }
  await target.context().close();
}
{
  // The room in the tiles does not shrink at a later fit: pressing Exclude right after typing starts one, and has to get its click.
  const narrowPage = async (width) => {
    // (Without the offline copy, which is not what is tried here.)
    const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: "block" });
    const target = await context.newPage();
    await target.goto(origin);
    await target.waitForFunction(() => globalThis.patworksPage?.numbers());
    await idle(target);
    await target.addStyleTag({ content: "* { overflow-anchor: none !important; }" }); // (which Safari lacks)
    await target.evaluate(() => (document.getElementById("curation-form-panel").open = true));
    return target;
  };
  // Type `value` in a field, press Exclude sample `at` px below its top edge (above its bottom edge when negative) and hold it until the fit's result has come: whether the button stayed, how many results were drawn while it was down and by the click, and what is excluded.
  const typeAndExclude = async (target, id, field, value, at) => {
    await target.selectOption("#exclude-id", id);
    await target.focus(field);
    // (In stages the field can be in another one: going back to Exclude leaves it, and starts the fit whose result is to come during the press.)
    if (inStages) await target.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
    await target.keyboard.press("ControlOrMeta+A");
    await target.keyboard.type(value);
    await target.evaluate(() => document.getElementById("exclude-id-button").scrollIntoView({ block: "center" }));
    const { posted } = await target.evaluate(() => globalThis.patworksPage.engine());
    const pressed = await pressWhile(target, "#exclude-id-button", async () => {
      if (inStages) await target.evaluate(() => globalThis.patworksPage.slowWorker());
      await answered(target, posted);
    }, { y: at });
    await idle(target);
    return [pressed, await target.evaluate(() => globalThis.patworksPage.state().excluded.map((entry) => entry.id))];
  };
  for (const width of [320, 390]) {
    const target = await narrowPage(width);
    for (const lv of ["vandervoet", "4"]) {
      await target.selectOption("#lv", lv);
      await idle(target);
    }
    check(`layout: at ${width} px, the van der Voet rule left for 4 LV, then a window typed and Exclude sample pressed: it stays and gets its click`, await typeAndExclude(target, "C7", "#window-from", "440", -6), [[true, 0, 1], ["C7"]]);
    // Batches of unequal size, whole: two folds hold more of them out together than five, and the note that says so is longer.
    const labels = Object.entries({ "Kampagne-2024-Nord": 9, "Kampagne-2024-Sued": 2, "Kampagne-2025-Ost": 2, "Kampagne-2025-West": 2, K5: 2, T1: 8 }).flatMap(([label, count]) => Array(count).fill(label));
    const lines = labels.map((label, i) => [`S${i}`, label === "T1" ? "test" : "calibration", label, ((i * 7) % 11) + i / 10, ...Array.from({ length: 14 }, (_, j) => Math.sin(i * 1.3 + j) + Math.cos(i * i * 0.7 + 3 * j) + j * ((i * 7) % 11) * 0.1)].join(","));
    await target.setInputFiles("#spectra-open", { name: "unequal.csv", mimeType: "text/csv", buffer: Buffer.from([["id", "role", "batch", "y", ...Array.from({ length: 14 }, (_, j) => 1000 + 10 * j)].join(","), ...lines].join("\n")) });
    await target.waitForFunction(() => /^Opened unequal/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
    await idle(target);
    await target.selectOption("#cv-method", "venetian");
    await idle(target);
    const limited = () => target.evaluate(() => (/training without (batch(?:es)?) /.exec(document.getElementById("tile-lv-note").textContent) ?? [])[1]);
    const before = await limited();
    const pressed = await typeAndExclude(target, "S3", "#cv-folds", "2", 6);
    check(`layout: at ${width} px, folds typed that hold more batches out together, so that a longer note says how few rows are left: the same`, [before, pressed, await limited()], ["batch", [[true, 0, 1], ["S3"]], "batches"]);
    await target.context().close();
  }
  {
    // A window that overfits: RPDC 6597.33, one digit more than its line has room for here.
    const target = await narrowPage(390);
    const pressed = await typeAndExclude(target, "C7", "#window-from", "1340", 6);
    check("layout: at 390 px, a window typed that gives an RPD of four digits: the same", [pressed, /^RPDC \d{4,}\./.test(await target.textContent("#tile-rpdc"))], [[[true, 0, 1], ["C7"]], true]);
    await target.context().close();
  }
  {
    // One batch far off, and a model that extrapolates to it: errors with a digit more than the span of the references (1.3), each named three times.
    const target = await narrowPage(320);
    const far = Array.from({ length: 38 }, (_, i) => [`S${i}`, i < 30 ? "calibration" : "test", i < 30 ? `A${Math.floor(i / 6) + 1}` : "T1", ((((i * 7) % 11) + i / 10) / 10).toFixed(4), ...Array.from({ length: 14 }, (_, j) => Math.sin(i * 1.3 + j) + Math.cos(i * i * 0.7 + 3 * j) + j * ((i * 7) % 11) * 0.1 + (i < 30 ? 60 * (Math.floor(i / 6) + 1) * Math.sin(j * 1.7 + Math.floor(i / 6)) : 0))].join(","));
    await target.setInputFiles("#spectra-open", { name: "far.csv", mimeType: "text/csv", buffer: Buffer.from([["id", "role", "batch", "y", ...Array.from({ length: 14 }, (_, j) => 1000 + 10 * j)].join(","), ...far].join("\n")) });
    await target.waitForFunction(() => /^Opened far/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
    await idle(target);
    const heights = [];
    const before = await target.textContent("#tile-rmsep-note");
    const height = async () => (await excludeAt(target))[0];
    await target.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
    await target.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
    await target.selectOption("#lv", "10");
    for (const width of [320, 390, 507, 768]) (await target.setViewportSize({ width, height: 1000 }), heights.push([width, await height()]));
    const waiting = await target.evaluate(() => Boolean(document.body.dataset.busy));
    await target.evaluate(() => globalThis.patworksPage.slowWorker());
    await idle(target);
    const moved = [];
    for (const [width, y] of heights) (await target.setViewportSize({ width, height: 1000 }), (await height()) !== y && moved.push([width, (await height()) - y]));
    check("layout: a study of batches whose errors get a digit more than the span of the references: the result does not move the buttons that exclude", [/every row 0\./.test(before), waiting, /every row 1\d\./.test(await target.textContent("#tile-rmsep-note")), moved], [true, true, true, []]);
    await target.context().close();
  }
  // A study whose rank limits the components: once a model on screen has said so, that note too has its room.
  const target = await openPage(browser, origin, errors);
  const rows = Array.from({ length: 30 }, (_, i) => [`S${i}`, i < 22 ? "calibration" : "test", (i * 7) % 11, ...Array.from({ length: 12 }, (_, j) => Math.sin(i * 1.3 + j) + j * ((i * 7) % 11) * 0.1)].join(","));
  await target.setInputFiles("#spectra-open", { name: "rank.csv", mimeType: "text/csv", buffer: Buffer.from([["id", "role", "y", ...Array.from({ length: 12 }, (_, j) => 1000 + 10 * j)].join(","), ...rows].join("\n")) });
  await target.waitForFunction(() => /^Opened rank/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
  await idle(target);
  await target.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
  await target.selectOption("#model", "pcr");
  await idle(target);
  const noted = /numerical rank of a training fold allows/.test(await target.textContent("#tile-lv-note"));
  const WIDTHS = [375, 390, 507, 694, 768, 834, 1024, 1194];
  const places = async () => {
    const at = [];
    for (const width of WIDTHS) {
      await target.setViewportSize({ width, height: 1000 });
      at.push(...(await excludeAt(target)));
    }
    return at;
  };
  await target.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  const moved = [];
  for (const lv of ["2", "vandervoet", "auto", "1"]) {
    await target.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
    await target.selectOption("#lv", lv);
    const asked = await places();
    if (!(await target.evaluate(() => Boolean(document.body.dataset.busy)))) moved.push([lv, "no fit was under way"]);
    await target.evaluate(() => globalThis.patworksPage.slowWorker());
    await idle(target);
    const come = await places();
    come.forEach((y, i) => y !== asked[i] && moved.push([lv, WIDTHS[i], asked[i], y]));
  }
  check(`layout: a study whose rank limits the components: no result moves the buttons that exclude, from ${WIDTHS[0]} to ${WIDTHS.at(-1)} px`, [noted, moved], [true, []]);
  await target.context().close();
}
{
  // Pressing a button is what leaves the field typed in: the button gets its click, also at its left edge, and only then may the field's new width move it.
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true });
  const target = await context.newPage();
  await target.goto(origin);
  await target.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–" && !document.body.dataset.busy, null, { timeout: 60000 });
  await target.click("#curation-form-panel summary");
  await target.fill("#range-from", "1300");
  // Which element gets the click is all that is asked: it does nothing.
  await target.evaluate(() =>
    document.addEventListener(
      "click",
      (event) => {
        globalThis.clicked = event.target.id || event.target.tagName;
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    ),
  );
  const presses = {
    tap: (x, y) => target.touchscreen.tap(x, y),
    click: async (x, y) => {
      await target.mouse.move(x, y);
      await target.mouse.down();
      await target.waitForTimeout(90);
      await target.mouse.up();
    },
    "slow click": async (x, y) => {
      await target.mouse.move(x, y);
      await target.mouse.down();
      await target.waitForTimeout(700); // longer than the 300 ms of fitNumberFields, twice
      await target.mouse.up();
    },
  };
  const sizesItself = await target.evaluate(() => getComputedStyle(document.getElementById("range-to")).fieldSizing === "content");
  const settled = () => target.waitForTimeout(700); // fitNumberFields looks every 300 ms whether the press is over
  // (The window's end starts with a long value, which its limits then make a short one: it becomes narrower.)
  for (const [field, button, start] of [["range-to", "exclude-range-button", ""], ["window-to", "preset-full", "-12500.125"]]) {
    const place = () =>
      target.evaluate(
        (ids) => {
          const [a, b] = ids.map((id) => document.getElementById(id).getBoundingClientRect());
          return { x: b.x, y: b.y + b.height / 2, apart: [b.x - a.x, b.y - a.y] };
        },
        [field, button],
      );
    const got = {};
    for (const [how, press] of Object.entries(presses)) {
      for (const value of sizesItself ? ["1350.5", "-12500.125"] : ["-12500.125"]) {
        await target.fill(`#${field}`, "");
        await target.evaluate(() => document.activeElement.blur());
        await fitted(target);
        await idle(target);
        if (start) await target.evaluate(([id, long]) => void (document.getElementById(id).value = long), [field, start]);
        await target.focus(`#${field}`);
        await target.keyboard.press("ControlOrMeta+A");
        await target.keyboard.type(value);
        await target.locator(`#${button}`).scrollIntoViewIfNeeded();
        await target.evaluate(() => (globalThis.clicked = "nothing"));
        const before = await place();
        await press(before.x + 4, before.y);
        await target.waitForTimeout(50);
        const clicked = await target.evaluate(() => globalThis.clicked);
        // Afterwards the button has moved (the field has taken its value's width), so the press did test the wait.
        await fitted(target);
        const after = await place();
        const moved = Math.abs(after.apart[0] - before.apart[0]) > 5 || Math.abs(after.apart[1] - before.apart[1]) > 5;
        got[`${how}, ${value}`] = moved ? clicked : `${clicked}, but the button had no cause to move`;
      }
    }
    check(`fields: a press on the left edge of ${button}, right after typing in ${field}, is its click`, got, Object.fromEntries(Object.keys(got).map((key) => [key, button])));
  }
  // Going straight from one field to the next: the one typed in stays put, and the one just left takes its width when that is over.
  // (Without field-sizing the window's fields have room for any ordinary value from the start.)
  await target.selectOption("#cv-method", "kfold"); // shows the seed
  const pairs = [["range-from", "range-to", "400", sizesItself ? "1300.5" : "-12500.125"], ["cv-folds", "cv-seed", "5", "12"], ...(sizesItself ? [["window-from", "window-to", "400", "1200.5"]] : [])];
  for (const [left, next, short, value] of pairs) {
    await target.fill(`#${left}`, short);
    await target.evaluate(() => document.activeElement.blur());
    await fitted(target);
    await idle(target);
    const apart = () =>
      target.evaluate(
        (ids) => {
          const [a, b] = ids.map((id) => document.getElementById(id).getBoundingClientRect());
          return [b.x - a.x, b.y - a.y];
        },
        [left, next],
      );
    const same = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1);
    await target.focus(`#${left}`);
    await target.keyboard.press("ControlOrMeta+A");
    await target.keyboard.type(value);
    await target.keyboard.press("Tab");
    const before = await apart();
    await target.keyboard.type("18");
    await settled();
    await target.keyboard.type("00");
    const during = await apart();
    const typedInto = await target.evaluate(() => document.activeElement.id);
    await target.evaluate(() => document.activeElement.blur());
    await fitted(target);
    await idle(target);
    check(`fields: ${next} stays put while it is typed in, right after ${left}, which is fitted afterwards`, [typedInto, same(before, during), same(during, await apart()), (await fields(target)).cut], [next, true, false, []]);
  }
  // Text that is no number: the field's value is then empty, but what was typed has to be seen to be corrected.
  await target.focus("#range-to");
  await target.keyboard.press("ControlOrMeta+A");
  await target.keyboard.type("-12500.12.5e");
  await target.evaluate(() => document.activeElement.blur());
  await fitted(target);
  check("fields: one left with text that is no number shows it whole", [await target.evaluate(() => document.getElementById("range-to").validity.badInput), (await fields(target)).cut], [true, []]);
  await context.close();
}
{
  const context = await browser.newContext({ viewport: { width: 384, height: 512 }, hasTouch: true });
  const target = await context.newPage();
  await target.goto(origin);
  await target.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–" && !document.body.dataset.busy, null, { timeout: 60000 });
  check("layout: at half of 768 px (a page zoom of 200 %) no number field cuts off its value", (await fields(target)).cut, []);
  await context.close();
}

{
  // What a result writes has its room before it comes: a control under a finger stays there. (The cards at the foot are
  // open; the Calibration/test split card is closed: what its picture moves in it is not looked at.)
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  const target = await context.newPage();
  await target.goto(origin);
  await target.waitForFunction(() => globalThis.patworksPage?.engine().worker && !document.body.dataset.busy, null, { timeout: 60000 });
  await target.evaluate(() => ["curation-form-panel", "checks-panel", "transfer-panel"].forEach((id) => (document.getElementById(id).open = true)));
  await target.waitForFunction(() => /^Checks the model/.test(document.getElementById("checks-model").textContent) && /^Transfers the model/.test(document.getElementById("transfer-model").textContent), null, { timeout: 60000 });
  // The words that hold a text's room are of the same letters as the text: others would take another line at some widths.
  const letters = await target.evaluate(() => {
    const look = (element, part) => ["fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "lineHeight"].map((name) => getComputedStyle(element, part)[name]).join();
    const pairs = [...document.querySelectorAll(".room")].map((room) => [[...room.children].find((one) => !one.dataset.room), [...room.children].find((one) => one.dataset.room)]).filter(([text, held]) => text && held);
    return [pairs.length > 15, pairs.filter(([text, held]) => look(text) !== look(held, "::before")).map(([text]) => text.id || text.className)];
  });
  check("layout: the room of a text is kept by words of the same letters", letters, [true, []]);
  const moved = await movedByResults(target);
  check("layout: no result of 14 changes of settings moves a control or a plot, at 375 to 1194 px, also with wider letters", [moved.length, moved.slice(0, 5)], [0, []]);
  await context.close();
}

check("no page logged an error", errors, []);
await browser.close();
close();
if (failures) {
  console.error(`${failures} check(s) failed in ${mode}`);
  process.exit(1);
}
console.log(`Core page checks passed in ${mode}.`);
