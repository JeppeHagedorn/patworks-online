#!/usr/bin/env node
// Two things at once in the page, in a browser: what one of them must not do to the other.
//   - saved analyses opened straight after each other, or in two tabs: the
//     entries of a file are in the logs once, and one that fails stops none.
//
//   NODE_PATH=$(npm root -g) node tools/check_page_turns.mjs [--browser=webkit] [--commit=<revision>] [--only=<words of a section>]
//
// --commit: the page as that commit has it, to see these checks fail on a page
// from before a correction. (See tools/page_browser.mjs for the browsers.)
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { launchBrowser, servePage } from "./page_browser.mjs";
import { idle } from "./saved_analyses.mjs";

const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
let failures = 0;
const check = (what, actual, wanted = true) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `\n       got ${JSON.stringify(actual)}\n    wanted ${JSON.stringify(wanted)}`}`);
};
const { origin, close } = await servePage({ commit: option("commit") ?? null });
const browser = await launchBrowser();
const errors = [];
const sections = [];
const section = (name, run) => sections.push([name, run]);

const text = (page, id) => page.textContent(`#${id}`);
/** A context of its own browser storage, without the offline copy (which is not what is tried here). */
const newContext = (options = {}) => browser.newContext({ viewport: { width: 1024, height: 768 }, acceptDownloads: true, serviceWorkers: "block", ...options });
/** A page in `context` at `query`, with its first model on screen, the worker running and the Curation form open. */
const openPage = async (context, query = "/?lv=4") => {
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  await page.goto(`${origin}${query}`);
  await ready(page);
  return page;
};
const ready = async (page) => {
  await page.waitForFunction(() => globalThis.patworksPage?.engine().worker && globalThis.patworksPage.numbers(), null, { timeout: 60000 });
  await idle(page);
  await page.evaluate(() => (document.getElementById("curation-form-panel").open = true));
};
/** Another tab that holds the Web Locks of these records (names after "patworks-online:") until release(). */
const holder = async (context, ...names) => {
  const page = await context.newPage();
  await page.goto(`${origin}/sw.js`);
  await page.evaluate(
    (list) => Promise.all(list.map((name) => new Promise((held) => void navigator.locks.request(`patworks-online:${name}`, () => (held(), new Promise((release) => (globalThis.releases ??= []).push(release))))))),
    names,
  );
  return { release: () => page.evaluate(() => globalThis.releases.splice(0).forEach((release) => release())) };
};
const slow = (page, how = {}) => page.evaluate((options) => globalThis.patworksPage.slowWorker(options), how);
const click = (page, id) => page.evaluate((name) => document.getElementById(name).click(), id);
const exclude = (page, id) => page.evaluate((name) => ((document.getElementById("exclude-id").value = name), document.getElementById("exclude-id-button").click()), id);
const excluded = (page) => page.evaluate(() => globalThis.patworksPage.state().excluded.map((entry) => entry.id));
/** The stored log entries of a study ("beer", or a record's key), without where they came from. */
const stored = (page, key = "beer") =>
  page.evaluate((name) => {
    const { exposures = [], curation = [] } = JSON.parse(localStorage.getItem(`patworks-online:${name}:logs:v4`) ?? "{}");
    return [exposures, curation].map((log) => log.map(({ imported: _file, conflict: _conflict, ahead: _ahead, ...entry }) => JSON.stringify(entry)));
  }, key);
const save = async (page) => {
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#analysis-save")]);
  return readFileSync(await download.path());
};
const analysis = (buffer, name) => ({ name, mimeType: "application/json", buffer });
/** Until `file` was opened or refused (the status line says which). */
const settled = (page, name) => page.waitForFunction((file) => document.getElementById("file-status").textContent.includes(file) && !document.body.dataset.busy, name, { timeout: 60000 }).then(() => text(page, "file-status"));

// ---------------------------------------------------------------- saved analyses in turn
section("saved analyses opened straight after each other", async () => {
  // A file with entries in both logs: locked, C7 excluded, another model seen.
  const writer = await newContext();
  const author = await openPage(writer);
  await author.check("#blind");
  await author.click("#reveal");
  await idle(author);
  await exclude(author, "C7");
  await author.waitForFunction(() => globalThis.patworksPage.state().excluded.length);
  await idle(author);
  const file = await save(author);
  const brought = JSON.parse(file);
  const counts = [brought.blind.exposures.length, brought.curation.log.length];
  await writer.close();
  /** Of the entries stored: how many of the file's there are, and how many are there twice. */
  const kept = async (page) => {
    const logs = await stored(page);
    const own = [brought.blind.exposures, brought.curation.log].map((log) => log.map((entry) => JSON.stringify(entry)));
    return logs.map((log, i) => [own[i].filter((entry) => log.includes(entry)).length, log.length - new Set(log).size]);
  };
  const wanted = counts.map((count) => [count, 0]);
  check("(the file brings entries of both logs)", counts.every((count) => count > 0));
  for (const [when, before, after] of [
    ["while the first is read", (page) => page.evaluate(() => {
      const read = File.prototype.text;
      File.prototype.text = async function (...args) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        return read.apply(this, args);
      };
    })],
    ["while the first is fitted", (page) => slow(page, { delay: 700 }), (page) => slow(page)],
    ["while the first waits for the study's log", (page) => holder(page.context(), "beer")],
  ]) {
    const context = await newContext();
    const page = await openPage(context);
    const held = await before(page);
    await page.setInputFiles("#analysis-open", analysis(file, "first.json"));
    await page.waitForTimeout(when.endsWith("log") ? 600 : 200);
    await page.setInputFiles("#analysis-open", analysis(file, "second.json"));
    await page.waitForTimeout(600);
    await held?.release();
    const said = await settled(page, "second.json");
    await after?.(page);
    await idle(page);
    check(`the same file twice, ${when}: every entry is in the logs once, the second is open`, [await kept(page), /^Opened second\.json: all 60 saved predictions match/.test(said), await excluded(page)], [wanted, true, ["C7"]]);
    await context.close();
  }
  {
    const context = await newContext();
    const page = await openPage(context);
    await page.setInputFiles("#analysis-open", analysis(Buffer.from("no JSON"), "broken.json"));
    await page.setInputFiles("#analysis-open", analysis(file, "whole.json"));
    check("a file that cannot be read, then a good one: the good one opens", [/^Opened whole\.json: all 60/.test(await settled(page, "whole.json")), await kept(page)], [true, wanted]);
    await context.close();
  }
  {
    // Both tabs know what is new to them before either has stored it.
    const context = await newContext();
    const tabs = [await openPage(context), await openPage(context)];
    const held = await holder(context, "beer");
    const names = ["both.json", "both (copy).json"];
    for (const [i, tab] of tabs.entries()) await tab.setInputFiles("#analysis-open", analysis(file, names[i]));
    await tabs[0].waitForTimeout(1200);
    const before = await kept(tabs[0]);
    await held.release();
    const said = await Promise.all(tabs.map((tab, i) => settled(tab, names[i])));
    for (const tab of tabs) await idle(tab);
    check("the same file in two tabs at once, under two names: every entry is in the logs once, and it is open in both", [before, await kept(tabs[0]), said.map((line) => /^Opened both.*\.json: all 60/.test(line))], [counts.map(() => [0, 0]), wanted, [true, true]]);
    await context.close();
  }
});

for (const [name, run] of sections) {
  if (option("only") && !name.includes(option("only"))) continue;
  console.log(`\n${name}`);
  await run();
}
console.log("");
check("no page logged an error", errors, []);
await browser.close();
close();
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("Turn checks passed.");
