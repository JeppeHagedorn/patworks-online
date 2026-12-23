#!/usr/bin/env node
// Two things at once in the page, in a browser: what one of them must not do to the other.
//   - saved analyses opened straight after each other, or in two tabs: the
//     entries of a file are in the logs once, and one that fails stops none;
//   - a split applied or left while a decision about a sample or a range, or a
//     saved analysis, is under way, and the reverse: one of them is refused
//     with a reason, never lost. Two decisions still run beside each other, and
//     two files still queue;
//   - Lock, or blind mode off, and the page left before its log was free: the
//     entry is there afterwards. Either during a fit: refused, as it would name
//     the model just left.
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

// ---------------------------------------------------------------- splits against exclusions and files
const SPECTRA = Buffer.from([["id", "role", "y", ...Array.from({ length: 12 }, (_, j) => 1000 + 10 * j)].join(","), ...Array.from({ length: 30 }, (_, i) => [`S${i}`, i < 22 ? "calibration" : "test", (i * 7) % 11, ...Array.from({ length: 12 }, (_, j) => Math.sin(i * 1.3 + j) + j * ((i * 7) % 11) * 0.1)].join(","))].join("\n"));
const openSpectra = async (page, name = "other.csv") => {
  await page.setInputFiles("#spectra-open", { name, mimeType: "text/csv", buffer: SPECTRA });
  await page.waitForFunction((file) => document.getElementById("file-status").textContent.startsWith(`Opened ${file}`), name, { timeout: 30000 });
  await idle(page);
};
/** Preview a split of `size` test rows in the card, ready for Apply. */
const propose = async (page, size) => {
  if (!(await page.isVisible("#split-test"))) await page.click("#split-toggle");
  await page.waitForSelector("#split-test");
  if (await page.isVisible("#split-replace")) await page.check("#split-replace");
  await page.fill("#split-test", String(size));
  await page.dispatchEvent("#split-test", "change");
  await page.click("#split-preview");
  await page.waitForSelector("#split-apply:not([hidden])");
  if (await page.isVisible("#split-confirm")) await page.check("#split-confirm");
};
const inUse = (page) => page.evaluate(() => globalThis.patworksPage.split().key);
/** The other file with a split of 6 test rows in use, its test results seen: the page, and the split's record. */
const withSplit = async (context) => {
  const page = await openPage(context, "/?lv=2");
  await openSpectra(page);
  await propose(page, 6);
  await page.click("#split-apply");
  await page.waitForFunction(() => /^Split applied/.test(document.getElementById("split-status").textContent), null, { timeout: 30000 });
  await idle(page);
  await click(page, "reveal");
  await idle(page);
  return { page, key: await inUse(page) };
};
const excludeRange = (page, from, to) => page.evaluate(([a, b]) => ((document.getElementById("range-from").value = a), (document.getElementById("range-to").value = b), document.getElementById("exclude-range-button").click()), [from, to]);
/** The decisions stored for every record of the file, by record: "excluded S21", "split left", ... */
const decisions = (page) => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => /csv-.*:logs:v4$/.test(key)).map(([key, raw]) => [key.slice("patworks-online:".length, -":logs:v4".length), JSON.parse(raw).curation.map((entry) => [entry.action, entry.id ?? entry.range?.join("–")].filter(Boolean).join(" "))])));
const splitSaid = (page) => page.waitForFunction(() => /^(Split applied|Not applied|Not restored|The file's roles are back|Failed)/.test(document.getElementById("split-status").textContent) && !document.body.dataset.busy, null, { timeout: 30000 }).then(() => text(page, "split-status"));

section("a split against exclusions and files", async () => {
  // A decision waits for the log of the roles in use when the split is asked for: it is stored there, and the split, which was asked for without it, is refused.
  for (const [what, act, entry] of [
    ["a sample excluded", (page) => exclude(page, "S0"), "excluded S0"],
    ["a range excluded", (page) => excludeRange(page, 1020, 1030), "variables excluded 1020–1030"],
  ]) {
    for (const [then, prepare, press, said] of [
      ["another split applied", (page) => propose(page, 7), (page) => click(page, "split-apply"), /^Not applied: the exclusions changed before it could be stored; preview again\. Nothing changed\.$/],
      ["the file's roles restored", (page) => page.check("#split-confirm"), (page) => click(page, "split-restore"), /^Not restored: the exclusions changed before it could be stored; try again\. Nothing changed\.$/],
    ]) {
      const context = await newContext();
      const { page, key } = await withSplit(context);
      await prepare(page);
      const before = await decisions(page);
      const held = await holder(context, key);
      const sample = await page.evaluate(() => [...document.getElementById("exclude-id").options].some((option) => option.value === "S0"));
      await act(page);
      await press(page);
      await page.waitForTimeout(300);
      await held.release();
      const status = await splitSaid(page);
      await idle(page);
      const after = await decisions(page);
      const added = Object.fromEntries(Object.entries(after).map(([name, list]) => [name === key ? "in use" : name, list.slice(before[name]?.length ?? 0)]).filter(([, list]) => list.length));
      check(`${what} while its log is held up, then ${then}: the decision is kept, the split refused with the reason`, [sample, added, said.test(status) || status, (await inUse(page)) === key, await page.evaluate(() => globalThis.patworksPage.invariant().ok)], [true, { "in use": [entry] }, true, true, true]);
      await context.close();
    }
  }
  {
    // The same, decided in another tab: this one has not heard of it when it has the lock.
    const context = await newContext();
    const { page, key } = await withSplit(context);
    await propose(page, 7);
    const other = await openPage(context, "/?lv=2");
    await openSpectra(other);
    check("(the other tab has the same split)", await inUse(other), key);
    // (What the browser tells tabs of a write is kept from this one, as if it came late.)
    await page.evaluate(() => window.addEventListener("storage", (event) => event.stopImmediatePropagation(), true));
    const held = await holder(context, key);
    await exclude(other, "S0");
    await click(page, "split-apply");
    await page.waitForTimeout(300);
    await held.release();
    const status = await splitSaid(page);
    await idle(page);
    check("a sample excluded in another tab before the split could be stored: refused, and this tab follows the exclusion", [/^Not applied: the exclusions changed before it could be stored/.test(status) || status, await inUse(page), await excluded(page)], [true, key, ["S0"]]);
    await context.close();
  }
  for (const [what, act, words] of [
    ["a sample excluded", (page) => exclude(page, "S0"), "exclusion of S0"],
    ["a sample restored", (page) => page.evaluate(() => document.querySelector('#curation-list button.restore[data-key$="S1"]').click()), "restore of S1"],
    ["a range excluded", (page) => excludeRange(page, 1020, 1030), "exclusion of 1020–1030"],
  ]) {
    // The other way round: the split waits, and a decision is asked for.
    const context = await newContext();
    const { page, key } = await withSplit(context);
    await exclude(page, "S1");
    await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length);
    await idle(page);
    await propose(page, 7);
    const held = await holder(context, key);
    await click(page, "split-apply");
    await page.waitForTimeout(150);
    await act(page);
    const said = await text(page, "curation-status");
    await held.release();
    const status = await splitSaid(page);
    await idle(page);
    const wanted = new RegExp(`^Not recorded \\(${words}.*\\): the calibration and test rows are being changed; try again in a moment\\. Nothing changed\\.$`);
    const now = await inUse(page);
    check(`${what} while a split waits for its lock: refused, which the page still says with the new roles; the split is applied`, [wanted.test(said) || said, (await text(page, "curation-status")) === said, /^Split applied/.test(status) || status, now !== key, (await decisions(page))[now].filter((entry) => !entry.startsWith("split")), (await decisions(page))[key].slice(-1)], [true, true, true, true, ["excluded S1"], ["split left"]]);
    await context.close();
  }
  {
    // A saved analysis of the split in use, asked for while another split waits; and the reverse.
    const writer = await newContext();
    const { page: author } = await withSplit(writer);
    await exclude(author, "S0");
    await author.waitForFunction(() => globalThis.patworksPage.state().excluded.length);
    await idle(author);
    const file = await save(author);
    await writer.close();
    const context = await newContext();
    const { page, key } = await withSplit(context);
    await propose(page, 7);
    await page.evaluate(() => {
      const read = File.prototype.text;
      File.prototype.text = async function (...args) {
        await new Promise((resolve) => setTimeout(resolve, 700));
        return read.apply(this, args);
      };
    });
    await page.setInputFiles("#analysis-open", analysis(file, "late.json"));
    await page.waitForTimeout(100);
    await click(page, "split-apply");
    const refused = await page.waitForFunction(() => /^Not applied/.exec(document.getElementById("split-status").textContent) && document.getElementById("split-status").textContent, null, { timeout: 500 }).then((said) => said.jsonValue(), () => null);
    const opened = await settled(page, "late.json");
    await idle(page);
    check("a split asked for while a saved analysis is being read: refused with the reason, the file opens on the split in use", [refused, /^Opened late\.json/.test(opened) || opened, await inUse(page), await excluded(page)], ["Not applied: a saved analysis is being opened; try again in a moment. Nothing changed.", true, key, ["S0"]]);
    check("... and once it is open, the file's roles can be restored", await page.isEnabled("#split-restore"));
    if (!(await page.isEnabled("#split-restore"))) await page.evaluate(() => document.getElementById("split-confirm").dispatchEvent(new Event("change")));
    const held = await holder(context, key);
    await click(page, "split-restore");
    await page.waitForTimeout(150);
    await page.setInputFiles("#analysis-open", analysis(file, "later.json"));
    await page.waitForFunction(() => /^later\.json/.test(document.getElementById("file-status").textContent), null, { timeout: 1500 }).catch(() => {});
    const said = await text(page, "file-status");
    await held.release();
    const status = await splitSaid(page).catch(() => text(page, "split-status"));
    await idle(page);
    check("a saved analysis asked for while the file's roles are being restored: not opened, with the reason; the roles are back", [said, /^The file's roles are back/.test(status) || status, (await inUse(page)).includes("~")], ["later.json was not opened: the calibration and test rows are being changed; open it again in a moment. Nothing changed.", true, false]);
    await context.close();
  }
  {
    // What is not refused: a second decision while the first waits.
    const context = await newContext();
    const page = await openPage(context);
    const held = await holder(context, "beer");
    await exclude(page, "C7");
    await exclude(page, "C9");
    await page.waitForTimeout(200);
    await held.release();
    await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length === 2, null, { timeout: 15000 }).catch(() => {});
    await idle(page);
    check("two samples excluded one after the other while the log is held up: both are", await excluded(page), ["C7", "C9"]);
    await context.close();
  }
});

// ---------------------------------------------------------------- Lock and blind mode off
section("Lock, or blind mode off, before the log is free or the fit is done", async () => {
  const outcome = async (page) => [await text(page, "tile-rmsep"), await page.isChecked("#blind")];
  const how = (page) => page.evaluate(() => globalThis.patworksPage.logLines("blind").map((line) => /^(.*?, (\d+) LV, .*): ([a-z ]+), /.exec(line)?.slice(2, 4).join(" LV: ") ?? line));
  const aside = (page) => page.evaluate(() => (JSON.parse(localStorage.getItem("patworks-online:beer:held:v4") ?? "{}").exposures ?? []).map((entry) => entry.how));
  for (const [what, press, entry] of [["Lock", "reveal", "locked"], ["blind mode off", "blind", "blind mode switched off"]]) {
    for (const [away, leave] of [
      ["the page reloaded", async (page) => (await page.reload(), page)],
      ["the tab closed and another opened", async (page) => {
        const context = page.context();
        await page.close();
        return openPage(context);
      }],
    ]) {
      const context = await newContext();
      let page = await openPage(context);
      await page.check("#blind");
      await idle(page);
      const held = await holder(context, "beer");
      await click(page, press);
      const shown = await text(page, "tile-rmsep");
      page = await leave(page);
      await page.waitForFunction(() => globalThis.patworksPage?.numbers(), null, { timeout: 60000 });
      const kept = await aside(page);
      await held.release();
      await ready(page);
      const seen = [await outcome(page), await how(page)];
      check(`${what} while another tab holds the log, ${away}: hidden again, and the entry is in the log`, [shown, kept, ...seen], ["0.792", [entry], ["hidden", true], [`4 LV: ${entry}`]]);
      await click(page, "reveal");
      await idle(page);
      const record = (await stored(page))[0].map((line) => JSON.parse(line).how);
      check("... pressed again, both are stored, each once", [await outcome(page), record], [["0.792", true], [entry, "locked"]]);
      await context.close();
    }
  }
  {
    // The very first Lock: there is no record yet to keep the entry beside.
    const context = await newContext();
    const held = await holder(context, "beer");
    const page = await openPage(context);
    await click(page, "blind");
    await click(page, "reveal");
    await page.reload();
    await page.waitForFunction(() => globalThis.patworksPage?.numbers(), null, { timeout: 60000 });
    const seen = [await outcome(page), await how(page)];
    await held.release();
    await idle(page);
    await page.waitForFunction(() => localStorage.getItem("patworks-online:beer:logs:v4"), null, { timeout: 10000 }).catch(() => {});
    check("the first Lock of this browser, the page reloaded before there is a record: hidden, the entry in the log, and stored once", [...seen, (await stored(page))[0].map((line) => JSON.parse(line).how)], [["hidden", true], ["4 LV: locked"], ["locked"]]);
    await context.close();
  }
  {
    // Only hidden for a while: what was kept beside the record is not there twice once the write has its turn.
    const context = await newContext();
    const page = await openPage(context);
    await page.check("#blind");
    await idle(page);
    const held = await holder(context, "beer");
    await click(page, "reveal");
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      delete document.visibilityState;
    });
    const kept = await aside(page);
    await held.release();
    await idle(page);
    const record = await page.evaluate(() => { const { blind, revealed } = JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4")); return { blind, revealed }; });
    check("Lock while another tab holds the log, the page hidden and shown again: locked, with one entry", [kept, await outcome(page), await how(page), (await stored(page))[0].length, record], [["locked"], ["0.792", true], ["4 LV: locked"], 1, { blind: true, revealed: true }]);
    await context.close();
  }
  for (const [what, press, refusal, entry] of [
    ["Lock", "reveal", "Not locked: the model for the last change is still being fitted. Lock once it is on screen.", "locked"],
    ["blind mode off", "blind", "Blind mode is still on: the model for the last change is still being fitted. Switch it off once it is on screen.", "blind mode switched off"],
  ]) {
    const context = await newContext();
    const page = await openPage(context);
    await page.check("#blind");
    await idle(page);
    await slow(page, { hold: true });
    await page.selectOption("#lv", "5");
    await click(page, press);
    const during = [await text(page, "file-status"), await how(page), await outcome(page)];
    await slow(page);
    await idle(page);
    const after = [await text(page, "tile-lv"), await outcome(page), await how(page)];
    await click(page, press);
    await idle(page);
    check(`${what} while 5 LV are fitted and 4 are on screen: refused with the reason; afterwards it names the 5`, [during, after, await how(page), (await outcome(page))[0] !== "hidden"], [[refusal, [], ["hidden", true]], ["5", ["hidden", true], []], [`5 LV: ${entry}`], true]);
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
