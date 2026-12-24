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
//     the model just left;
//   - a control pressed (web/press.js) while a result, another tab's change, a
//     decision or a split whose log came free, another file or a saved analysis
//     that is opened, or a card's own worker writes to the page:
//     nothing is written until the press is over, the press counts, and what
//     waited is on screen when it does. A press that never ends holds nothing up
//     for longer than five seconds.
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
import { answered, pressWhile } from "./presses.mjs";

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
/** Does the text hold what is wanted? The text itself when not. */
const says = (words, pattern) => pattern.test(words) || words;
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

section("a split applied or left, and its result", async () => {
  const WIDTHS = [375, 744, 1024, 1194];
  const card = (page) => page.evaluate(() => ({ proposal: !document.getElementById("split-proposal").hidden, banner: !document.getElementById("split-banner").hidden, line: document.getElementById("split-line").textContent, status: document.getElementById("split-status").textContent }));
  /** Where the buttons that exclude are at every width. */
  const places = async (page) => {
    const found = [];
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 1000 });
      found.push(await page.evaluate(() => ["exclude-id-button", "exclude-range-button"].map((id) => Math.round(document.getElementById(id).getBoundingClientRect().y + scrollY)).join()));
    }
    return found;
  };
  for (const [name, open] of [["beer", null], ["a file with a test set", openSpectra]]) {
    const context = await newContext();
    const page = await openPage(context, "/?lv=2");
    if (open) await open(page);
    const steps = [
      ["a split applied, its test set blind", () => propose(page, 7), "split-apply"],
      ["another split applied, its test set shown", async () => {
        await propose(page, 6);
        await page.uncheck("#split-blind");
      }, "split-apply"],
      ["the file's roles restored", () => page.check("#split-confirm"), "split-restore"],
    ];
    for (const [what, prepare, press] of steps) {
      await prepare();
      await page.fill("#split-reason", "why");
      await slow(page, { hold: true });
      await click(page, press);
      await page.waitForFunction(() => /^(Split applied|The file's roles are back)/.test(document.getElementById("split-status").textContent), null, { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(100);
      const [asked, before, fitting] = [await card(page), await places(page), await page.evaluate(() => [Boolean(document.body.dataset.busy), document.getElementById("tile-rmsecv").textContent])];
      await slow(page);
      await idle(page);
      await page.waitForTimeout(60);
      const [came, after] = [await card(page), await places(page)];
      check(`${name}, ${what}: the card says so while the model is fitted, and the result moves no button at ${WIDTHS.join(", ")} px`, [fitting, asked.proposal, asked, before], [[true, "–"], false, came, after]);
    }
    await context.close();
  }
  {
    // One that is refused at the last moment is still there to be applied.
    const context = await newContext();
    const { page, key } = await withSplit(context);
    await propose(page, 7);
    const held = await holder(context, key);
    await click(page, "split-apply");
    await page.waitForTimeout(150);
    const waiting = await card(page);
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("full", "QuotaExceededError");
      };
    });
    await held.release();
    const status = await splitSaid(page);
    const now = await card(page);
    check("a split that cannot be stored: the proposal stays, and nothing says that it was applied", [waiting.proposal, /^Not applied/.test(status) || status, now.proposal, now.line === waiting.line, await inUse(page)], [true, true, true, true, key]);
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
  // The same with the tab closed, so that nothing of what it owed is left: only the entry says that the study was blind.
  const shows = (page) => page.evaluate(() => globalThis.patworksPage.logLines("blind").filter((line) => line.includes("seen")).length);
  for (const [what, prepare, press, entry, queries] of [
    ["the first Lock of this browser", null, "reveal", "locked", ["/?blind=1&lv=6", "/?lv=6"]],
    ["the first Lock, with a sample excluded before (a record that knows no blind mode)", "C7", "reveal", "locked", ["/?blind=1&lv=6", "/"]],
    ["blind mode on and off for the first time", null, "blind", "blind mode switched off", ["/?blind=1&lv=6", "/?lv=6"]],
  ]) {
    for (const query of queries) {
      const context = await newContext();
      const page = await openPage(context);
      if (prepare) {
        await exclude(page, prepare);
        await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length);
        await idle(page);
      }
      const held = await holder(context, "beer");
      await click(page, "blind");
      await click(page, press);
      const shown = (await text(page, "tile-rmsep")) !== "hidden";
      await page.close();
      const next = await context.newPage();
      next.on("pageerror", (error) => errors.push(error.message));
      await next.goto(`${origin}${query}`);
      await next.waitForFunction(() => globalThis.patworksPage?.numbers(), null, { timeout: 60000 });
      const waiting = await outcome(next);
      await held.release();
      await ready(next);
      const seen = [await outcome(next), await how(next), await shows(next)];
      check(`${what}, the tab closed before its log was free, then ${query} in a new one: hidden, and nothing is logged as seen`, [shown, waiting, ...seen], [true, ["hidden", true], ["hidden", true], [`4 LV: ${entry}`], 0]);
      await click(next, "reveal");
      await idle(next);
      const record = await next.evaluate(() => { const { blind, revealed, exposures } = JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4")); return [blind, revealed, exposures.map((e) => e.how)]; });
      check("... Lock shows them, and is stored with the entry before it", [(await outcome(next))[0] !== "hidden", record], [true, [true, true, [entry, "locked"]]]);
      await context.close();
    }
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
  {
    // The same for the first Lock ever: the tab that made it is still there, so it stands, for the other tab too.
    const context = await newContext();
    const held = await holder(context, "beer");
    const page = await openPage(context);
    await click(page, "blind");
    await click(page, "reveal");
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      delete document.visibilityState;
    });
    const other = await context.newPage();
    await other.goto(`${origin}/?blind=1&lv=4`);
    await other.waitForFunction(() => globalThis.patworksPage?.numbers(), null, { timeout: 60000 });
    const meanwhile = await outcome(other);
    await held.release();
    await idle(page);
    await ready(other);
    await other.waitForFunction(() => globalThis.patworksPage.state().revealed, null, { timeout: 10000 }).catch(() => {});
    check("the first Lock while another tab holds the log, its page only hidden: another tab is hidden until it is stored; then both know the lock, with one entry", [meanwhile, await outcome(page), await how(page), (await other.evaluate(() => globalThis.patworksPage.state().revealed)), (await stored(page))[0].map((line) => JSON.parse(line).how).filter((how) => how === "locked").length], [["hidden", true], ["0.792", true], ["4 LV: locked"], true, 1]);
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

// ---------------------------------------------------------------- presses
section("a control pressed while something else writes to the page", async () => {
  const calm = (page) => page.addStyleTag({ content: "* { overflow-anchor: none !important; }" }); // (which Safari lacks)
  const narrow = async (width, options = {}) => {
    const context = await newContext({ viewport: { width, height: 1024 }, ...options });
    // (Every message of every worker, to know that what is waited for has come.)
    await context.addInitScript(() => {
      globalThis.sent = [];
      globalThis.Worker = class extends Worker {
        constructor(...args) {
          super(...args);
          this.addEventListener("message", ({ data }) => globalThis.sent.push(data?.type ?? "answer"));
        }
      };
    });
    const page = await openPage(context, "/?lv=3");
    await calm(page);
    await page.evaluate(() => (document.getElementById("curation-form-panel").open = true));
    return page;
  };
  /** Ask for a fit with `ask`, its result held back; what lets it come, for pressWhile. */
  const held = async (page, ask) => {
    const { posted } = await page.evaluate(() => globalThis.patworksPage.engine());
    await slow(page, { hold: true });
    await ask();
    return async () => {
      await slow(page);
      await answered(page, posted);
    };
  };
  const set = (page, id, value) => page.evaluate(([name, now]) => {
    const field = document.getElementById(name);
    field.value = now;
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }, [id, value]);
  const pickOnChart = async (page, index = 6) => {
    await page.evaluate(() => document.querySelector("#chart-predicted").scrollIntoView());
    const at = await page.evaluate((i) => globalThis.patworksPage.point("predicted", "cal", i), index);
    await page.mouse.click(at.x, at.y);
    await page.waitForFunction(() => globalThis.patworksPage.state().selected);
  };
  const sends = (page, type) => page.waitForFunction((which) => (which ? globalThis.sent.includes(which) : globalThis.sent.length), type, { timeout: 60000 });
  const ok = [true, 0, 1];

  for (const width of [390, 768]) {
    const page = await narrow(width);
    await page.selectOption("#exclude-id", "C7");
    const comes = await held(page, () => page.evaluate(() => {
      const list = [...document.querySelectorAll("select")].find((select) => [...select.options].some((option) => option.value === "band"));
      list.value = "band";
      list.dispatchEvent(new Event("change", { bubbles: true }));
    }));
    const pressed = await pressWhile(page, "#exclude-id-button", comes);
    await idle(page);
    check(`at ${width} px, a preprocessing step added, whose summary gets longer with the result: Exclude sample gets its click`, [pressed, await excluded(page)], [ok, ["C7"]]);
    await page.context().close();
  }
  {
    const page = await narrow(744);
    await pickOnChart(page);
    await page.fill("#exclude-reason", "spectrum looks odd, bubble in the cell");
    const [first] = [await page.evaluate(() => globalThis.patworksPage.state().selected.id ?? null)];
    const comes = await held(page, async () => {
      await page.click("#exclude-sample");
      await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length);
    });
    await page.selectOption("#exclude-id", "C9");
    const pressed = await pressWhile(page, "#exclude-id-button", comes);
    await idle(page);
    check("at 744 px, a selected sample excluded with a reason, which the result tells at length: the next one's click counts", [pressed, (await excluded(page)).length, (await excluded(page)).includes("C9"), first === null || (await excluded(page)).includes(first)], [ok, 2, true, true]);
    await page.context().close();
  }
  {
    // Storage full as the result comes: the warning at the top of the page moves everything below it by some 130 px.
    const page = await narrow(1024);
    await page.check("#blind");
    await idle(page);
    await click(page, "reveal");
    await idle(page);
    await page.selectOption("#exclude-id", "C7");
    const comes = await held(page, () => set(page, "window-to", "2100"));
    const warned = () => page.isVisible("#storage-warning");
    let during;
    const pressed = await pressWhile(page, "#exclude-id-button", async () => {
      // (Another tab's change, which this one cannot take over: the warning.)
      await page.evaluate(() => {
        Storage.prototype.setItem = () => {
          throw new DOMException("full", "QuotaExceededError");
        };
        window.dispatchEvent(new StorageEvent("storage", { key: null }));
      });
      await comes();
      await page.waitForTimeout(250);
      during = await warned();
    });
    await page.waitForFunction(() => document.getElementById("curation-status").textContent, null, { timeout: 5000 }).catch(() => {});
    await idle(page);
    check("the storage is full as the result comes: no warning until the press counts, then the warning, and why the sample is not excluded", [pressed, during, await warned(), /storage is full or unavailable/.test(await text(page, "curation-status")), await excluded(page)], [ok, false, true, true, []]);
    await page.context().close();
  }
  for (const how of ["mouse", "touch", "space"]) {
    const page = await narrow(768, { hasTouch: how === "touch" });
    await exclude(page, "C7");
    await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length);
    await idle(page);
    const comes = await held(page, () => set(page, "window-to", "2100"));
    const pressed = await pressWhile(page, "#curation-list button.restore", comes, { y: 20, how });
    await idle(page);
    check(`Restore pressed by ${how} while a result comes that builds its list again: restored`, [pressed, await excluded(page)], [ok, []]);
    await page.context().close();
  }
  {
    const page = await narrow(768);
    const comes = await held(page, () => set(page, "window-to", "2100"));
    const pressed = await pressWhile(page, "#share-list button", comes, { y: 10 });
    check("a row of the predictions pressed while a result comes that builds the list again: selected", [pressed, await page.evaluate(() => Boolean(globalThis.patworksPage.state().selected))], [ok, true]);
    await page.context().close();
  }
  {
    // The button that leaves the field typed in: the press itself asks for the fit.
    const page = await narrow(390);
    await page.selectOption("#exclude-id", "C7");
    const { posted } = await page.evaluate(() => globalThis.patworksPage.engine());
    await page.focus("#window-from");
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("1340");
    const pressed = await pressWhile(page, "#exclude-id-button", () => answered(page, posted));
    await idle(page);
    check("at 390 px, a window typed and Exclude sample pressed: the result waits, the click counts, and both are fitted", [pressed, await excluded(page), await page.evaluate(() => globalThis.patworksPage.state().from)], [ok, ["C7"], 1340]);
    await page.context().close();
  }
  for (const [what, press, entry] of [["Lock", "reveal", "locked"], ["blind mode off", "blind", "blind mode switched off"]]) {
    // It names the model that is on screen when the click counts, and is not refused as during a fit.
    const page = await narrow(1024);
    await page.check("#blind");
    await idle(page);
    const comes = await held(page, () => set(page, "lv", "5"));
    const pressed = await pressWhile(page, `#${press}`, comes, { x: 6, y: 6 });
    await idle(page);
    const log = await page.evaluate(() => globalThis.patworksPage.logLines("blind").map((line) => /, (\d+ LV), .*?: ([a-z ]+), /.exec(line)?.slice(1).join(": ") ?? line));
    check(`${what} pressed while the result of 5 LV comes: one entry, for the model on screen`, [pressed, await text(page, "tile-lv"), log, (await text(page, "tile-rmsep")) !== "hidden"], [ok, "5", [`5 LV: ${entry}`], true]);
    await page.context().close();
  }
  for (const width of [390, 744, 1024]) {
    // A decision that waited for the log another tab held.
    const page = await narrow(width);
    await pickOnChart(page);
    await page.fill("#exclude-reason", "spectrum looks odd, bubble in the cell");
    const log = await holder(page.context(), "beer");
    await page.click("#exclude-sample");
    await page.selectOption("#exclude-id", "C9");
    const curation = () => page.evaluate(() => ["curation-list", "curation-log-list", "curation-status", "exclude-reason"].map((id) => document.getElementById(id)?.textContent));
    const before = await curation();
    let during;
    const [still, , atClick] = await pressWhile(page, "#exclude-id-button", async () => {
      await log.release();
      await page.waitForTimeout(400);
      during = JSON.stringify(await curation()) === JSON.stringify(before);
      during &&= (await stored(page))[1].length === 1; // (it is in the log by then)
    });
    await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length === 2, null, { timeout: 5000 }).catch(() => {});
    await idle(page);
    check(`at ${width} px, the log comes free for one exclusion while Exclude sample is pressed for another: nothing moves or is said until the click, both are excluded`, [still, during, atClick !== null, (await excluded(page)).length, (await stored(page))[1].length], [true, true, true, 2, 2]);
    await page.context().close();
  }
  {
    // What another tab decides comes as a storage event.
    const page = await narrow(1024);
    const other = await openPage(page.context(), "/?lv=3");
    await page.selectOption("#exclude-id", "C9");
    await page.bringToFront();
    let during;
    const [still, drawn, atClick] = await pressWhile(page, "#exclude-id-button", async () => {
      await exclude(other, "C7");
      await other.waitForFunction(() => globalThis.patworksPage.state().excluded.length);
      await page.waitForTimeout(400);
      during = await excluded(page);
    });
    await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length === 2, null, { timeout: 5000 }).catch(() => {});
    await idle(page);
    check("another tab excludes a sample while Exclude sample is pressed for another: followed after the press, both are excluded", [still, drawn, during, atClick !== null, (await excluded(page)).sort()], [true, 0, [], true, ["C7", "C9"]]);
    await page.context().close();
  }
  for (const width of [390, 768, 1024]) {
    // The diagnostics card's own worker answers.
    const page = await narrow(width);
    const rest = () => page.waitForFunction(() => !document.body.dataset.diagnosticsBusy && !document.body.dataset.busy, null, { timeout: 30000 });
    await page.evaluate(() => (document.getElementById("diagnostics-panel").open = true));
    await page.waitForTimeout(200);
    await rest();
    await pickOnChart(page);
    await rest();
    await page.evaluate(() => (globalThis.__patworksTestOnlyDiagnosticsDelayMs = 1500));
    await page.selectOption("#lv", "5");
    await idle(page);
    await page.evaluate(() => (globalThis.sent = []));
    let busy;
    const card = () => page.evaluate(() => [Boolean(document.body.dataset.diagnosticsBusy), document.getElementById("diagnostics-panel").textContent]);
    const before = await card();
    const [still, drawn, atClick] = await pressWhile(page, "#diagnostics-exclude", async () => {
      await sends(page);
      await page.waitForTimeout(250);
      busy = await card();
    }, { x: 20, y: 5 });
    await rest();
    check(`at ${width} px, the Sample diagnostics come while its Exclude is pressed: nothing in the card changes, the sample is excluded`, [before[0], busy[0] && busy[1] === before[1], still, drawn, atClick !== null, (await excluded(page)).length], [true, true, true, 0, true, 1]);
    await page.context().close();
  }
  {
    // The other cards with a worker of their own; each is started while a button of the page is down (a script's click is no release).
    const page = await narrow(1024);
    for (const id of ["checks-panel", "transfer-panel", "code-panel"]) await page.evaluate((name) => (document.getElementById(name).open = true), id);
    await page.waitForSelector("#transfer-example:not([hidden])");
    await page.click("#transfer-example");
    await page.waitForSelector("#transfer-run:not([disabled])", { timeout: 30000 });
    await page.fill("#script", 'print("first"); print("second");');
    await page.selectOption("#perm-count", "99");
    const cards = {
      "Model checks": ["perm-run", "perm-status", /^(Done|Finished|Ran|Run)/],
      "Calibration transfer": ["transfer-run", "transfer-status", /^(Done|Finished|Transferred|Ran|Run)/],
      "Scripts": ["script-run", "script-status", /^Done in/],
      "Check this code": ["code-run", "code-status", /same|match|equal|identical/i],
    };
    for (const [what, [button, status, done]] of Object.entries(cards)) {
      const now = () => page.evaluate((name) => [document.getElementById(name).textContent, document.getElementById("script-output").textContent], status);
      let during;
      let started;
      const [, , atClick] = await pressWhile(page, "#exclude-range-button", async () => {
        started = await page.evaluate(([name, line]) => {
          globalThis.sent = [];
          document.getElementById(name).click();
          return [document.getElementById(line).textContent, document.getElementById("script-output").textContent];
        }, [button, status]);
        await sends(page, "done");
        await page.waitForTimeout(250);
        during = JSON.stringify(await now()) === JSON.stringify(started);
      }, { rest: 0 });
      const after = await now();
      check(`${what}: what its worker sends is written after the press`, [during, atClick !== null, JSON.stringify(after) !== JSON.stringify(started) && (done.test(after[0]) || after[0])], [true, true, true]);
    }
    await page.context().close();
  }
  for (const from of [false, true]) {
    // The word beside a box is the larger target for a finger: it ticks what the person saw, whatever another tab made of it meanwhile.
    for (const [what, selector, at, how] of [["the box", "#blind", { x: 5, y: 5 }, "mouse"], ["the word Blind", 'label[for="blind"]', { x: 40, y: 9 }, "mouse"], ["the word Blind", 'label[for="blind"]', { x: 40, y: 9 }, "touch"]]) {
      const page = await narrow(1024, { hasTouch: how === "touch" });
      const other = await openPage(page.context(), "/?lv=3");
      if (from) await click(page, "blind");
      await idle(page);
      await other.waitForFunction((on) => document.getElementById("blind").checked === on, from);
      await page.bringToFront();
      let during;
      await pressWhile(page, selector, async () => {
        await click(other, "blind");
        await page.waitForTimeout(400);
        during = await page.isChecked("#blind");
      }, { ...at, how });
      await idle(page);
      await other.waitForTimeout(200);
      const stands = (tab) => tab.evaluate(() => [document.getElementById("blind").checked, document.getElementById("tile-rmsep").textContent === "hidden"]);
      const seen = [await stands(page), await stands(other)];
      const kept = await page.evaluate(() => JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4")).blind);
      check(`${what} pressed by ${how} to turn blind mode ${from ? "off" : "on"} while another tab does the same: ${from ? "off" : "on"}, in both tabs and in the log`, [what === "the box" ? "" : during, ...seen, kept], [what === "the box" ? "" : from, [!from, !from], [!from, !from], !from]);
      await page.context().close();
    }
  }
  {
    // Every other checkbox and radio button of the page with a label, by both: something that waited writes the other state into it.
    const page = await narrow(1024);
    await page.evaluate(() => document.querySelectorAll("#app details").forEach((panel) => (panel.open = true)));
    await page.click("#split-toggle");
    await page.waitForSelector("#split-replace");
    await page.check("#split-replace"); // (which lets the others of its card be changed)
    await page.waitForSelector("#grid-pls");
    await page.waitForTimeout(300);
    const names = ["show-test", "split-replace", "split-scale", "perm-rechoose", "grid-pls", "grid-pcr", "view-model", "drag-exclude"];
    const wrong = [];
    for (const name of names) {
      const radio = /^(view|drag)-/.test(name); // (drawn by its label, which alone can be pressed)
      for (const by of radio ? [`label[for="${name}"]`] : [`#${name}`, `label[for="${name}"]`]) {
        await page.evaluate((id) => {
          const control = document.getElementById(id);
          if (control.type === "radio" && control.checked) document.getElementById({ "view-model": "view-raw", "drag-exclude": "drag-window" }[id]).click();
        }, name);
        await idle(page);
        const before = await page.isChecked(`#${name}`);
        const width = (await page.locator(by).first().boundingBox()).width;
        await pressWhile(page, by, () => page.evaluate(async (id) => {
          const { whenReleased } = await import("./press.js");
          const control = document.getElementById(id);
          globalThis.changes = 0;
          control.addEventListener("change", () => globalThis.changes++, { once: true });
          whenReleased(() => (control.checked = !control.checked));
        }, name), { x: by.startsWith("#") ? 5 : width - 12, y: 6, rest: 0 });
        await idle(page);
        const [now, changes] = await page.evaluate((id) => [document.getElementById(id).checked, globalThis.changes], name);
        if (now === before || changes !== 1) wrong.push(`${by}: ${before} before, ${now} after, ${changes} changes`);
      }
    }
    check("every other checkbox and radio button, pressed itself or by its label while something else sets it: what the person chose stands", wrong, []);
    await page.context().close();
  }
  for (const by of ["#perm-rechoose", 'label[for="perm-rechoose"]']) {
    // A box that the result fixes: it says what is so, whatever was pressed.
    const page = await narrow(1024);
    await page.evaluate(() => (document.getElementById("checks-panel").open = true));
    await page.waitForFunction(() => !document.getElementById("perm-rechoose").disabled);
    await page.check("#perm-rechoose");
    const comes = await held(page, () => set(page, "lv", "auto"));
    await pressWhile(page, by, comes, { x: by.startsWith("#") ? 5 : 60, y: 6 });
    await idle(page);
    check(`${by} pressed while a result comes that fixes it: ticked and fixed, as the result has it`, await page.evaluate(() => ["checked", "disabled"].map((name) => document.getElementById("perm-rechoose")[name])), [true, true]);
    await page.context().close();
  }
  // Presses that do not end in a click.
  const until = async (page, comes) => {
    const count = await page.evaluate(() => globalThis.patworksPage.engine().drawn);
    await comes();
    const start = Date.now();
    await page.waitForFunction((n) => globalThis.patworksPage.engine().drawn > n, count, { timeout: 20000, polling: 10 });
    return Date.now() - start;
  };
  const button = async (page) => {
    await page.evaluate(() => document.getElementById("exclude-id-button").scrollIntoView({ block: "center" }));
    const box = await page.locator("#exclude-id-button").boundingBox();
    return { x: box.x + 9, y: box.y + 9 };
  };
  {
    const page = await narrow(768, { hasTouch: true });
    const { x, y } = await button(page);
    let comes = await held(page, () => set(page, "window-to", "2100"));
    await page.mouse.move(x, y);
    await page.mouse.down();
    const start = Date.now();
    await until(page, comes);
    const long = Date.now() - start;
    check("a press that never ends: the result is drawn after five seconds", long > 4500 && long < 7500 ? true : long);
    await page.mouse.up();
    await idle(page);

    const touch = await page.context().newCDPSession?.(page).catch(() => null);
    if (touch) {
      comes = await held(page, () => set(page, "window-to", "2110"));
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      const count = await page.evaluate(() => globalThis.patworksPage.engine().drawn);
      await comes();
      await page.waitForTimeout(250);
      const waits = (await page.evaluate(() => globalThis.patworksPage.engine().drawn)) === count;
      const took = await until(page, () => touch.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] }));
      check("a touch that the browser takes over (a scroll that starts on a button): drawn as soon as it does", [waits, took < 350 || took], [true, true]);
      await idle(page);
    }

    // The finger up, and no click with it (or later, as Safari may send it): 400 ms more. Told by events made here, as no browser here does it.
    comes = await held(page, () => set(page, "window-to", "2120"));
    const pointer = (type) => page.evaluate((name) => document.getElementById("exclude-id-button").dispatchEvent(new PointerEvent(name, { bubbles: true, isPrimary: true, button: 0, pointerId: 77, pointerType: "touch" })), type);
    await pointer("pointerdown");
    await comes();
    await page.waitForTimeout(100);
    const late = await page.evaluate(() => new Promise((resolve) => {
      const { drawn } = globalThis.patworksPage.engine();
      const start = performance.now();
      document.getElementById("exclude-id-button").dispatchEvent(new PointerEvent("pointerup", { bubbles: true, isPrimary: true, button: 0, pointerId: 77, pointerType: "touch" }));
      const look = () => (globalThis.patworksPage.engine().drawn > drawn ? resolve(performance.now() - start) : setTimeout(look, 5));
      look();
    }));
    check("a finger up without a click: the result waits 400 ms for a late one", (late > 380 && late < 1500) || late);
    await idle(page);

    // Nothing that can be pressed under the mouse, or another button of it: the result does not wait.
    const heading = await page.locator("h1").first().boundingBox();
    comes = await held(page, () => set(page, "window-to", "2130"));
    await page.evaluate(() => scrollTo(0, 0));
    await page.mouse.move(heading.x + 5, heading.y + 5);
    await page.mouse.down();
    const free = await until(page, comes);
    await page.mouse.up();
    check("the mouse down on plain text holds no result back", free < 1500 || free);
    await page.context().close();
  }
});

section("a control pressed while the calibration and test rows change, or another file or a saved analysis is opened", async () => {
  /** What the change writes, as far as it is there (the card's own parts are, once it was opened). */
  const seen = (page) => page.evaluate(() => {
    const [banner, proposal, blind] = ["split-banner", "split-proposal", "blind"].map((id) => document.getElementById(id));
    return JSON.stringify(["split-line", "split-status", "split-banner-text", "blind-status", "script-files", "lede", "tile-rmsecv"].map((id) => document.getElementById(id)?.textContent ?? null).concat(banner.hidden, proposal?.hidden ?? null, blind.checked));
  });
  const ticked = (page, id) => page.isChecked(`#${id}`);
  const open = async (width, how) => {
    const context = await newContext({ viewport: { width, height: 900 }, hasTouch: how === "touch" });
    const page = await openPage(context);
    await page.addStyleTag({ content: "* { overflow-anchor: none !important; }" }); // (which Safari lacks)
    return page;
  };
  const apply = async (page, size) => {
    await propose(page, size);
    await page.click("#split-apply");
    await splitSaid(page);
    await idle(page);
  };
  /** `ask` for the change while the logs `names` are held; `first` happens, they come free, and `then` happens, while the label of `box` is down. */
  const pressed = async (page, names, ask, box, { how = "mouse", first, then } = {}) => {
    const log = names.length ? await holder(page.context(), ...names) : null;
    await page.bringToFront();
    await ask();
    await page.waitForTimeout(150);
    const before = await seen(page);
    let during;
    const [still, drawn, atClick] = await pressWhile(page, `label[for="${box}"]`, async () => {
      await first?.();
      await log?.release();
      await page.waitForTimeout(400);
      await then?.();
      during = await seen(page);
    }, { x: 30, how });
    return { press: [still, drawn, atClick !== null], calm: during === before };
  };
  const counts = { press: [true, 0, true], calm: true };
  const freed = (page) => page.evaluate(async () => (await navigator.locks.query()).held.filter(({ name }) => name.startsWith("patworks-online:")).length);

  for (const width of [820, 1024]) for (const how of ["mouse", "touch"]) for (const what of ["applied", "left"]) {
    const page = await open(width, how);
    if (what === "applied") await propose(page, 7);
    else {
      await apply(page, 7);
      await page.check("#split-confirm");
    }
    const from = await inUse(page);
    const shows = await ticked(page, "show-test");
    let locks;
    const outcome = await pressed(page, ["beer:split"], () => page.click(what === "applied" ? "#split-apply" : "#split-restore"), "show-test", { how, then: async () => (locks = await freed(page)) });
    const status = await splitSaid(page);
    await idle(page);
    check(`at ${width} px, a split ${what} whose log comes free while Show test is pressed by ${how}: nothing moves or is said until the click, no log is held for it, the click counts, and the roles change`, [outcome, locks, (await ticked(page, "show-test")) !== shows, /^(Split applied|The file's roles are back)/.test(status) || status, (await inUse(page)) !== from], [counts, 0, true, true, true]);
    await page.context().close();
  }
  {
    // Beer is locked, its results on screen; the split comes with a blind test set of its own, which this click was not for.
    const page = await open(1024);
    await page.check("#blind");
    await click(page, "reveal");
    await idle(page);
    await propose(page, 7);
    const outcome = await pressed(page, ["beer:split"], () => page.click("#split-apply"), "blind");
    await splitSaid(page);
    await idle(page);
    check("the word Blind pressed to switch blind mode off as a blind split is stored: the test set of the split stays hidden", [outcome, await ticked(page, "blind"), await text(page, "tile-rmsep"), /~/.test(await inUse(page)) || (await inUse(page))], [counts, true, "hidden", true]);
    await page.context().close();
  }
  {
    // Refused once its log is free.
    const page = await open(1024);
    await apply(page, 6);
    await propose(page, 7);
    const from = await inUse(page);
    const outcome = await pressed(page, [from], async () => {
      await page.click("#split-apply");
      await page.evaluate(() => {
        Storage.prototype.setItem = () => {
          throw new DOMException("full", "QuotaExceededError");
        };
      });
    }, "show-test");
    const status = await splitSaid(page);
    check("a split that turns out not to fit in the storage while Show test is pressed: said after the click, which counts", [outcome, /^Not applied: this browser's storage is full/.test(status) || status, await inUse(page)], [counts, true, from]);
    await page.context().close();
  }
  const csv = { name: "other.csv", mimeType: "text/csv", buffer: SPECTRA };
  /** The same rows as instrument files with their table of references. */
  const instrument = () => {
    const rows = SPECTRA.toString().split("\n").slice(1).map((line) => line.split(","));
    const lines = (y) => ["##JCAMP-DX=4.24", "##DATA TYPE=NEAR INFRARED SPECTRUM", "##XUNITS=NANOMETERS", "##YUNITS=ABSORBANCE", "##NPOINTS=12", "##FIRSTX=1000", "##LASTX=1110", "##XFACTOR=1", "##YFACTOR=1", "##XYPOINTS=(XY..XY)", ...y.map((v, j) => `${1000 + 10 * j}, ${Number(v).toFixed(6)}`), "##END=", ""];
    return [
      ...rows.map(([id, , , ...y]) => ({ name: `${id}.jdx`, mimeType: "text/plain", buffer: Buffer.from([`##TITLE=${id}`, ...lines(y)].join("\n")) })),
      { name: "table.csv", mimeType: "text/csv", buffer: Buffer.from(["id,role,y", ...rows.map(([id, role, y]) => `${id},${role},${y}`)].join("\n")) },
    ];
  };
  /** Choose other spectra, which are not read to the end before read() (their key, a digest, is the last thing asked for). */
  const choose = async (page, files) => {
    await page.evaluate(() => {
      const digest = crypto.subtle.digest;
      const go = new Promise((resolve) => (globalThis.readOn = resolve));
      crypto.subtle.digest = async function (...args) {
        await go;
        return digest.apply(this, args);
      };
    });
    await page.setInputFiles("#spectra-open", files);
    await page.waitForTimeout(500);
  };
  const openSpectraLater = async (page) => {
    await choose(page, csv);
    await read(page);
  };
  const read = async (page) => {
    await page.evaluate(() => globalThis.readOn());
    await page.waitForTimeout(300);
  };
  for (const what of ["applied", "left"]) {
    // A file opened meanwhile stays: the split, which is stored, does not take the page away from it.
    const page = await open(1024);
    if (what === "applied") await propose(page, 7);
    else {
      await apply(page, 7);
      await page.check("#split-confirm");
    }
    await pressed(page, ["beer:split"], async () => {
      await page.click(what === "applied" ? "#split-apply" : "#split-restore");
      await choose(page, csv);
    }, "show-test", { first: () => read(page) });
    const status = await splitSaid(page);
    await idle(page);
    const file = (await inUse(page)).split("-")[0];
    await click(page, "study-beer");
    await idle(page);
    check(`a file opened, then a split ${what}, while Show test is pressed: the file stays on screen, the card says so, and beer then opens ${what === "applied" ? "with the split" : "with its own roles"}`, [file, /Another study was opened meanwhile and stays on screen; .* opens this way from now on\.$/.test(status) || status, (await inUse(page)).includes("~")], ["csv", true, what === "applied"]);
    await page.context().close();
  }
  for (const [what, prepare] of [["beer blind", (page) => page.check("#blind")], ["a split of beer in use", (page) => apply(page, 7)]]) {
    for (const [width, box, files, key] of [[820, "show-test", csv, "csv"], [820, "blind", csv, "csv"], [1024, "show-test", instrument(), "spectra"], [1024, "blind", csv, "csv"]]) {
      const page = await open(width);
      await prepare(page);
      await idle(page);
      const outcome = await pressed(page, [], () => choose(page, files), box, { first: () => read(page) });
      await page.waitForFunction(() => /^Opened /.test(document.getElementById("file-status").textContent), null, { timeout: 15000 });
      await idle(page);
      check(`at ${width} px, ${what}, ${files.length ? "instrument files" : "another file"} opened while the word of #${box} is pressed: nothing of it is written until the click, which counts`, [outcome, (await inUse(page)).split("-")[0]], [counts, key]);
      await page.context().close();
    }
  }
  {
    // It waits for a saved analysis that is being read; that one is refused while the control is pressed.
    const page = await open(1024);
    await page.check("#blind");
    await idle(page);
    const broken = () => page.setInputFiles("#analysis-open", analysis(Buffer.from("no JSON"), "broken.json"));
    await broken(); // (the status line, which does not wait, then says the same twice and moves nothing)
    await settled(page, "broken.json");
    const outcome = await pressed(page, [], async () => {
      await page.evaluate(() => {
        const text = File.prototype.text;
        const go = new Promise((resolve) => (globalThis.analysisOn = resolve));
        File.prototype.text = async function (...args) {
          if (this.name.endsWith(".json")) await go;
          return text.apply(this, args);
        };
      });
      await broken();
      await openSpectraLater(page);
    }, "show-test", { first: () => page.evaluate(() => globalThis.analysisOn()) });
    await idle(page);
    check("another file that waited for a saved analysis, which is refused while Show test is pressed: it comes after the click, which counts", [outcome, (await inUse(page)).split("-")[0]], [counts, "csv"]);
    await page.context().close();
  }
  // A saved analysis: it writes the box, the banner and the fields before its fit, and the logs after it.
  const savedAs = async (query, change = (page) => page, edit = (file) => file) => {
    const context = await newContext();
    const page = await openPage(context, query);
    await change(page);
    await idle(page);
    const file = edit(JSON.parse(await save(page)));
    await context.close();
    return Buffer.from(JSON.stringify(file));
  };
  const blindFile = await savedAs("/?blind=1&lv=6&pre=msc");
  const entries = (page) => page.evaluate(() => globalThis.patworksPage.state().exposures.map((entry) => entry.how));
  const give = (page, file, name = "saved.json") => page.setInputFiles("#analysis-open", analysis(file, name));
  for (const [width, how] of [[820, "mouse"], [1024, "mouse"], [820, "touch"], [1024, "space"]]) {
    const page = await open(width, how);
    const before = await seen(page);
    let during;
    let locks;
    const [still, drawn, atClick] = await pressWhile(page, how === "space" ? "#blind" : 'label[for="blind"]', async () => {
      await give(page, blindFile);
      await page.waitForTimeout(700);
      [during, locks] = [await seen(page), await freed(page)];
    }, { x: how === "space" ? 6 : 30, how });
    const said = await settled(page, "saved.json");
    await idle(page);
    check(`at ${width} px, Blind pressed by ${how} to switch blind mode on as an analysis saved in blind mode opens: nothing is written until the click, no log is held for it, blind mode is on, the test result stays hidden and nothing is logged as seen`, [[still, drawn, atClick !== null], during === before, locks, await ticked(page, "blind"), await text(page, "tile-rmsep"), await entries(page), /^Opened saved\.json: all 60/.test(said) || said], [[true, 0, true], true, 0, true, "hidden", [], true]);
    await page.context().close();
  }
  for (const [width, how, what, file] of [[820, "mouse", "saved in blind mode", blindFile], [1024, "touch", "with its test results locked", await savedAs("/?blind=1&lv=6&pre=msc", (page) => click(page, "reveal"))]]) {
    const page = await open(width, how);
    const outcome = await pressed(page, [], () => {}, "show-test", { how, then: () => give(page, file).then(() => page.waitForTimeout(700)) });
    await settled(page, "saved.json");
    await idle(page);
    check(`at ${width} px, Show test pressed by ${how} as an analysis ${what} opens: nothing of it is written until the click, which counts`, [outcome, await ticked(page, "show-test"), await ticked(page, "blind")], [counts, false, true]);
    await page.context().close();
  }
  {
    // Fitted and drawn, it waits for the log; that comes free under the press.
    const page = await open(1024);
    const curated = await savedAs("/?lv=6&pre=msc", (author) => exclude(author, "C7").then(() => author.waitForFunction(() => globalThis.patworksPage.state().excluded.length)));
    let locks;
    const outcome = await pressed(page, ["beer"], async () => {
      const { drawn } = await page.evaluate(() => globalThis.patworksPage.engine());
      await give(page, curated);
      await page.waitForFunction((count) => globalThis.patworksPage.engine().drawn > count, drawn);
    }, "show-test", { then: async () => (locks = [await freed(page), await text(page, "file-status"), await page.evaluate(() => document.querySelectorAll("#curation-log li").length)]) });
    const said = await settled(page, "saved.json");
    await idle(page);
    check("a saved analysis whose log comes free while Show test is pressed: what it says and its log entries wait for the click, which counts; no log is held for it", [outcome, locks, await ticked(page, "show-test"), /^Opened saved\.json: all/.test(said) || said, await excluded(page)], [counts, [0, "", 0], false, true, ["C7"]]);
    await page.context().close();
  }
  {
    // Refused once it was tried: what the press asked for stands.
    const page = await open(1024);
    const unfit = await savedAs("/?lv=6&pre=msc", undefined, (file) => (file.settings.excluded = Array.from({ length: 38 }, (_, i) => ({ id: `C${i + 1}`, reason: "", at: file.savedAt })), file)); // (the worker finds that two are too few)
    const log = await holder(page.context(), "beer"); // (so that the page itself must remember it)
    await page.bringToFront();
    const outcome = await pressed(page, [], () => {}, "blind", { then: () => give(page, unfit).then(() => page.waitForTimeout(700)) });
    const said = await page.waitForFunction(() => /^saved\.json/.test(document.getElementById("file-status").textContent) && document.getElementById("file-status").textContent, null, { timeout: 15000 }).then((handle) => handle.jsonValue());
    await page.waitForFunction(() => !globalThis.patworksPage.engine().busy);
    const now = async () => [await ticked(page, "blind"), await text(page, "tile-rmsep"), await entries(page)];
    const states = [await now()];
    await log.release();
    await idle(page);
    await page.reload();
    await ready(page);
    states.push(await now());
    check("Blind pressed to switch blind mode on as a saved analysis opens that cannot be fitted: refused, and blind mode is on, also after a reload", [outcome, /could not be fitted.*nothing was changed\.$/.test(said) || said, states], [counts, true, [[true, "hidden", []], [true, "hidden", []]]]);
    await page.context().close();
  }
  {
    // What else can come while it waits: a decision of another tab, a split, another file.
    const page = await open(1024);
    const other = await openPage(page.context());
    await propose(page, 7);
    let refused;
    // (The card's answer to a click made here moves the box: this press is only what the file waits for.)
    await pressed(page, [], () => {}, "show-test", { then: async () => {
      await give(page, blindFile);
      await page.waitForTimeout(500);
      await exclude(other, "C9");
      await other.waitForFunction(() => globalThis.patworksPage.state().excluded.length);
      await click(page, "split-apply");
      await page.waitForTimeout(150);
      refused = await text(page, "split-status");
    } });
    await settled(page, "saved.json");
    await idle(page);
    const logged = (await stored(page))[1].map((entry) => JSON.parse(entry)).map(({ action, id }) => `${action} ${id}`);
    check("a sample excluded in another tab, and a split asked for, while an opened analysis waits for the end of a press: the split is refused with the reason, and the file, saved without exclusions, restores the sample, as logged", [refused, logged, await excluded(page), (await inUse(page)).includes("~"), await page.evaluate(() => globalThis.patworksPage.invariant().ok)], ["Not applied: a saved analysis is being opened; try again in a moment. Nothing changed.", ["excluded C9", "restored C9"], [], false, true]);
    await page.context().close();
  }
  const history = async (page) => (await stored(page))[1].map((entry) => JSON.parse(entry)).map(({ action, id, range }) => `${action} ${id ?? range.join("–")}`);
  for (const [button, change] of [["#exclude-id-button", ["excluded C7", "restored C7"]], ["#exclude-range-button", ["variables excluded 1100–1200", "variables restored 1100–1200"]]]) {
    // The press it waits for leaves something out itself: that decision comes while the file is fitted.
    const page = await open(1024);
    await page.evaluate(() => ["exclude-id", "range-from", "range-to"].forEach((id, k) => (document.getElementById(id).value = ["C7", "1100", "1200"][k])));
    await pressWhile(page, button, () => give(page, blindFile).then(() => page.waitForTimeout(700)));
    const said = await settled(page, "saved.json");
    await idle(page);
    const left = await page.evaluate(() => { const { excluded, excludedRanges } = globalThis.patworksPage.state(); return excluded.length + excludedRanges.length; });
    check(`${change[0]} with the very press that a saved analysis waits for: the file restores it, as logged and said, and no other tab is named`, [says(said, /^Opened saved\.json: all 60 saved predictions match.* Opening it changed the curation, as logged: restored (C7|1100–1200 nm)\.$/), await history(page), left, await page.evaluate(() => globalThis.patworksPage.invariant().ok), await text(page, "curation-status")], [true, change, 0, true, ""]);
    await page.context().close();
  }
  for (const where of ["here", "in another tab"]) {
    // Its changes are logged, and what it says waits for a press; meanwhile another decision is logged: here (it waited for the same log), or in another tab.
    const page = await open(1024);
    const other = where === "here" ? null : await openPage(page.context());
    const curated = await savedAs("/?lv=6&pre=msc", (author) => exclude(author, "C7").then(() => author.waitForFunction(() => globalThis.patworksPage.state().excluded.length)));
    await pressed(page, ["beer"], async () => {
      const { drawn } = await page.evaluate(() => globalThis.patworksPage.engine());
      await give(page, curated);
      await page.waitForFunction((count) => globalThis.patworksPage.engine().drawn > count, drawn);
      if (!other) await exclude(page, "C9");
    }, "show-test", { then: () => other && exclude(other, "C9").then(() => other.waitForFunction(() => globalThis.patworksPage.state().excluded.length > 1)) });
    const said = await settled(page, "saved.json");
    await idle(page);
    check(`a sample excluded ${where} once the changes of an opened analysis are logged: the page follows, and says who changed it`, [says(said, where === "here" ? /\. The exclusions were changed since; the page follows its log \(now C7, C9 excluded\)/ : /\. Another tab of this browser changed the exclusions since; the page follows its log \(now C7, C9 excluded\)/), (await excluded(page)).sort()], [true, ["C7", "C9"]]);
    await page.context().close();
  }
  for (const [drawnBefore, back] of [[false], [true], [false, true]]) {
    // Fitted and drawn, its changes wait for the log, and a setting is changed; the log comes free before that fit is over, or after it (or once the setting is changed back).
    const page = await open(1024);
    const curated = await savedAs("/?lv=6&pre=msc", (author) => exclude(author, "C7").then(() => author.waitForFunction(() => globalThis.patworksPage.state().excluded.length)));
    const log = await holder(page.context(), "beer");
    await page.bringToFront();
    const { drawn } = await page.evaluate(() => globalThis.patworksPage.engine());
    await give(page, curated);
    await page.waitForFunction((count) => globalThis.patworksPage.engine().drawn > count, drawn);
    await slow(page, drawnBefore ? {} : { hold: true });
    await page.selectOption("#cv-method", "contiguous");
    if (back) await page.selectOption("#cv-method", "venetian");
    if (drawnBefore) await page.waitForFunction((count) => globalThis.patworksPage.engine().drawn > count + 1, drawn);
    await log.release();
    await page.waitForFunction(() => /^Opened saved\.json/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
    const said = await text(page, "file-status");
    await slow(page);
    await idle(page);
    if (back) check("... a setting changed and changed back meanwhile: they are the file's, and its predictions are compared", [says(said, /^Opened saved\.json: all 60 saved predictions match/), (await text(page, "file-status")) === said, await page.evaluate(() => globalThis.patworksPage.state().cvMethod)], [true, true, "venetian"]);
    else check(`a setting changed while the changes of an opened analysis wait for the log of another tab, whose fit is ${drawnBefore ? "over" : "still under way"} when it comes free: no prediction is said to match, then or later`, [said, (await text(page, "file-status")) === said, await page.evaluate(() => globalThis.patworksPage.state().cvMethod), await excluded(page)], ["Opened saved.json, but the settings were changed before its changes were stored; nothing was compared. Opening it changed the curation, as logged: excluded C7.", true, "contiguous", ["C7"]]);
    await page.context().close();
  }
  {
    const page = await open(820);
    const outcome = await pressed(page, [], () => choose(page, csv), "show-test", { first: async () => {
      await give(page, blindFile);
      await page.waitForTimeout(300);
      await read(page);
    } });
    await page.waitForFunction(() => globalThis.patworksPage.split().key.startsWith("csv") && /^Opened other\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 15000 }).catch(() => {});
    await idle(page);
    const file = (await inUse(page)).split("-")[0];
    await click(page, "study-beer");
    await idle(page);
    check("other spectra opened after a saved analysis, both while Show test is pressed: the analysis first, for its own study, then the spectra; beer keeps the file's blind mode", [outcome, file, await ticked(page, "blind"), await text(page, "tile-rmsep")], [counts, "csv", true, "hidden"]);
    await page.context().close();
  }
  for (const file of [false, true]) {
    // A split that waited for the file's own roles to be unblinded comes back when Lock is stored; not over a file opened meanwhile.
    const page = await open(1024);
    const other = await openPage(page.context());
    await apply(other, 7);
    await page.check("#blind");
    await idle(page);
    await page.reload();
    await ready(page);
    const from = await inUse(page);
    const outcome = await pressed(page, ["beer"], async () => {
      await click(page, "reveal");
      if (file) await choose(page, csv);
    }, "show-test", { first: () => file && read(page) });
    if (file) await page.waitForTimeout(500);
    else await page.waitForFunction(() => globalThis.patworksPage.split().key.includes("~"), null, { timeout: 5000 }).catch(() => {});
    await idle(page);
    if (file) check("the same with another file opened just before: that file stays on screen", [from, outcome, (await inUse(page)).split("-")[0]], ["beer", counts, "csv"]);
    else check("the file's roles locked, whose log comes free while Show test is pressed: the split chosen for it comes back after the click, which counts", [from, outcome, (await inUse(page)).includes("~")], ["beer", counts, true]);
    await page.context().close();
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
