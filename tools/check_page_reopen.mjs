#!/usr/bin/env node
// Which model a locked study opens with, in a browser:
//   - the one that was locked last, with the test result it was locked for and
//     no new log entry: beer at every kind of address, a file, a file with
//     batches, a split; also when it was locked with an earlier version of the
//     page, whose own reload showed (and logged) another model;
//   - where that model cannot be built any more (exclusions, batches), another
//     one whose test results were seen here, and the page says why; else its
//     test results are held back until a lock;
//   - an address or a saved analysis that names another model: that one, held
//     back unless it was seen here, also in the Calibration transfer card;
//   - a study hidden by the person stays hidden; one that an earlier version
//     hid as it opened is locked still; one never locked opens as ever.
//
//   NODE_PATH=$(npm root -g) node tools/check_page_reopen.mjs [--browser=webkit] [--commit=<revision>] [--hides=<revision>] [--only=<words of a section>]
//
// --commit: the page as that commit has it in place of the one here, to see
// these checks fail on a page from before. --hides: see below. (The browsers: tools/page_browser.mjs.)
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
/** Does the text hold what is wanted? The text itself when not. */
const says = (words, pattern) => pattern.test(words) || words;

// A page from before a locked study opened with its locked model: it opened it with its own settings, and logged them.
const DEFAULTS = "c8d2910";
// The page with whole batches after that hid a study with batches that so opened with a model not seen here, with a key
// beside the record that says so. What it stored is written here as it wrote it; --hides=<its revision> has that page do it.
const HIDES = option("hides") ?? null;
const here = option("commit") ?? null;
const { origin, use, close } = await servePage({ commit: here, versions: true });
const browser = await launchBrowser();
const errors = [];
const sections = [];
const section = (name, run) => sections.push([name, run]);

const text = (page, id) => page.textContent(`#${id}`);
const newContext = (options = {}) => browser.newContext({ viewport: { width: 1024, height: 768 }, acceptDownloads: true, serviceWorkers: "block", ...options });
const ready = async (page) => {
  await page.waitForFunction(() => globalThis.patworksPage?.engine().worker && globalThis.patworksPage.engine().drawn > 0, null, { timeout: 60000 });
  await idle(page);
};
/** Another page of the version `at` in `context` (or `page` itself, taken there). */
const go = async (target, query = "/", at = here) => {
  use(at);
  const page = target.goto ? target : await target.newPage();
  if (!target.goto) {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  }
  await page.goto(`${origin}${query}`);
  await ready(page);
  return page;
};
const reload = async (page) => {
  await page.reload();
  await ready(page);
};
const click = async (page, id) => {
  await page.evaluate((name) => document.getElementById(name).click(), id);
  await idle(page);
};
const choose = async (page, id, value) => {
  await page.selectOption(`#${id}`, value);
  await idle(page);
};
const exclude = async (page, id) => {
  await page.evaluate((name) => ((document.getElementById("exclude-id").value = name), document.getElementById("exclude-id-button").click()), id);
  await page.waitForFunction((name) => globalThis.patworksPage.state().excluded.some((entry) => entry.id === name), id);
  await idle(page);
};
/** The model on screen, exactly: its settings and count, its cross-validation error and its test result (null: hidden). */
const model = (page) =>
  page.evaluate(() => {
    const state = globalThis.patworksPage.state();
    const n = globalThis.patworksPage.numbers();
    const classes = document.getElementById("ctile-test-ba").textContent;
    return [
      state.preprocess, state.from, state.to, state.model, state.model === "plsda" ? state.classes : null, state.cvMethod, state.cvMethod === "loo" ? 0 : state.folds, state.cvMethod === "kfold" ? state.seed : 0,
      ...(n ? [n.lv, n.rmsecv, n.rmsep, n.excludedIds.join()] : [document.getElementById("ctile-lv").textContent, document.getElementById("ctile-cv-ba").textContent, /\d/.test(classes) ? classes : null]),
    ];
  });
/** The blind-mode log on screen, and whether the record holds the same. */
const log = (page) =>
  page.evaluate(() => {
    const own = (list) => list.map((entry) => `${entry.how} ${entry.key}`);
    const { split } = globalThis.patworksPage;
    const record = JSON.parse(localStorage.getItem(`patworks-online:${split().key}:logs:v4`) ?? "{}");
    const shown = own(globalThis.patworksPage.state().exposures);
    return JSON.stringify(own(record.exposures ?? [])) === JSON.stringify(shown) ? shown : { shown, stored: own(record.exposures ?? []) };
  });
const status = (page) => text(page, "file-status");
/** The blind mode box without its log. */
const box = async (page) => (await text(page, "blind-status")).split(" Exposure log")[0];
const save = async (page) => {
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#analysis-save")]);
  return readFileSync(await download.path());
};
const openAnalysis = async (page, buffer, name = "saved.json") => {
  await page.setInputFiles("#analysis-open", { name, mimeType: "application/json", buffer });
  await page.waitForFunction((file) => document.getElementById("file-status").textContent.includes(file) && !document.body.dataset.busy, name, { timeout: 60000 });
  await idle(page);
  return status(page);
};
const openCsv = async (page, content, name) => {
  await page.setInputFiles("#spectra-open", { name, mimeType: "text/csv", buffer: Buffer.from(content) });
  await page.waitForFunction((file) => document.getElementById("file-status").textContent.startsWith(`Opened ${file}`), name, { timeout: 60000 });
  await idle(page);
  return status(page);
};

const NOTHING_NEW = /^Beer opened with the model locked here on .*\. Its test results were seen then; opening it showed nothing new\.$/;
const HELD = /It opened with a model whose test results were not seen here, so they were hidden: the blind mode box says why\.|Beer opened with a model whose test results were not seen here, so they were hidden: the blind mode box says why\./;

// ---------------------------------------------------------------- every kind of model
const KINDS = {
  "SNV, the lowest RMSECV": ["?blind=1", "lowest RMSECV of 1–10"],
  "MSC with a range left out": ["?blind=1&pre=msc", "lowest RMSECV of 1–10", async (page) => {
    await page.evaluate(() => ((document.getElementById("range-from").value = 1400), (document.getElementById("range-to").value = 1500), document.getElementById("exclude-range-button").click()));
    await page.waitForFunction(() => globalThis.patworksPage.state().excludedRanges.length);
    await idle(page);
  }],
  "a chain of three steps, 3 LV by hand": [`?blind=1&lv=3&pre=${encodeURIComponent("hampel(7,3)>vector(2)>whittaker(gcv)")}`, "set by you; lowest RMSECV at"],
  "a window, leave-one-out": ["?blind=1&cv=loo&from=1000&to=1500", "lowest RMSECV of 1–10"],
  "PCR, shuffled folds with a seed": ["?blind=1&cv=kfold&folds=7&model=pcr&lv=5", "PCR; set by you", async (page) => {
    await page.fill("#cv-seed", "11");
    await page.press("#cv-seed", "Enter");
    await page.waitForFunction(() => globalThis.patworksPage.state().seed === 11);
    await idle(page);
  }],
  "MSC, the van der Voet rule": ["?blind=1&pre=msc&lv=vandervoet", "van der Voet rule"],
  "PLS-DA with classes": ["?blind=1&model=plsda&classes=cut:10.6,11.5", "PLS-DA; highest CV balanced accuracy"],
};
section("every kind of model", async () => {
  for (const [name, [query, rule, prepare]] of Object.entries(KINDS)) {
    for (const [by, version] of [["this version", here], ["an earlier version", DEFAULTS]]) {
      const context = await newContext();
      const page = await go(context, `/${query}`, version);
      await prepare?.(page);
      await click(page, "reveal");
      const [locked, was] = [await model(page), await log(page)];
      // The earlier version shows its default at a reload, and logs it.
      if (version === DEFAULTS) await go(page, "/", version);
      const before = await log(page);
      await go(page, "/");
      const note = await text(page, name.startsWith("PLS-DA") ? "ctile-lv-note" : "tile-lv-note");
      const wanted = version === DEFAULTS ? /kept from the log; (lowest RMSECV at|the best CV balanced accuracy is at) \d/ : new RegExp(rule);
      check(`${name}, locked with ${by}: opens with that model and its test result, nothing logged`, [await model(page), await log(page), says(await status(page), NOTHING_NEW), says(note, wanted)], [locked, before, true, true]);
      if (version === DEFAULTS) check("... (the earlier version had logged another one)", was.length === 1 && before.length === (name === "SNV, the lowest RMSECV" ? 1 : 2) && before[0] === was[0]);
      await context.close();
    }
  }
});

// ---------------------------------------------------------------- addresses
section("addresses", async () => {
  let context = await newContext();
  let page = await go(context, "/?blind=1");
  await choose(page, "lv", "6");
  await click(page, "reveal");
  let [locked, was] = [await model(page), await log(page)];
  check("(locked)", [locked[8], was], [6, ["locked snv|400|2250|venetian|5||6"]]);
  for (const [what, query] of [["the address blind mode was started from", "/?blind=1"], ["... again", "/?blind=1"], ["the plain address", "/"]]) {
    await go(page, query);
    check(`${what}: the locked model, its test result, nothing logged`, [await model(page), await log(page), await page.isChecked("#blind"), says(await status(page), NOTHING_NEW)], [locked, was, true, true]);
  }
  // An address that names a model.
  await go(page, "/?lv=8");
  const lead = "Blind: test outcomes are hidden. This is not the model locked here on ";
  const held = async () => [(await model(page)).slice(8, 11).map((v, i) => (i === 1 ? typeof v : v)), await page.isVisible("#reveal"), await page.isVisible("#reblind")];
  check("?lv=8: that model, its test results held back, nothing logged", [await held(), await log(page), says(await status(page), HELD), says(await box(page), new RegExp(`^${lead}.*\\(SNV, 400–2250 nm, 6 LV, venetian blinds \\(5 folds\\)\\): the address of the page names this one\\. Its test results were not seen here; lock it to see them\\.$`))], [[[8, "number", null], true, true], was, true, true]);
  await choose(page, "lv", "5");
  check("... 5 chosen: held back too, and why now", [(await held())[0], says(await box(page), /: another one was chosen\. Its test results were not seen here/)], [[5, "number", null], true]);
  await choose(page, "lv", "6");
  check("... 6, the locked one: shown, no Lock", [await model(page), await page.isVisible("#reveal"), await log(page), await box(page)], [locked, false, was, "Unblinded. Models whose test results were not seen here stay hidden until you lock one."]);
  await choose(page, "lv", "8");
  check("... 8 again: held back", [(await held())[0], await log(page)], [[8, "number", null], was]);
  // What a file says of it, and Lock.
  const file = await save(page);
  const { blind, results } = JSON.parse(file);
  check("an analysis saved now says that its test results are hidden, and has none", [blind.blind, blind.revealed, "rmsep" in results], [true, false, false]);
  await click(page, "reveal");
  const eight = await model(page);
  check("... locked: shown and logged; that one opens next time", [typeof eight[10], await log(page)], ["number", [...was, "locked snv|400|2250|venetian|5||8"]]);
  await go(page, "/");
  check("... it does", [await model(page), (await log(page)).length], [eight, 2]);
  await go(page, "/?lv=6");
  check("the address of a model seen here before: shown, nothing logged, said", [await model(page), (await log(page)).length, says(await status(page), /^Beer did not open with the model locked here on .* 8 LV, .*\): the address of the page names this one\. It opened with a model whose test results were seen here on .* 6 LV, .*\. Opening it showed nothing new\.$/)], [locked, 2, true]);
  await context.close();

  // An iPad reloads a tab it had put aside at the address it was at.
  context = await newContext();
  page = await go(context, "/?blind=1&pre=msc&from=1100&lv=4&other=kept#top");
  await choose(page, "lv", "5");
  await click(page, "reveal");
  [locked, was] = [await model(page), await log(page)];
  await page.waitForFunction(() => !/blind/.test(location.search), null, { timeout: 5000 }).catch(() => {});
  check("Lock takes the settings out of the address, and nothing else", page.url(), `${origin}/?other=kept#top`);
  await reload(page);
  check("... so a reload of the tab has the locked model, not that of the address", [await model(page), await log(page), locked[0]], [locked, was, "msc"]);
  // Hidden by the person.
  await click(page, "reblind");
  await reload(page);
  const again = async () => [(await model(page)).slice(0, 2), (await model(page))[10], await log(page), await status(page), await box(page)];
  check("Blind again, then a reload: hidden, with the page's own settings, as ever", await again(), [["snv", 400], null, was, "", "Blind: test outcomes are hidden. Choose the model on the calibration data, then Lock and show test results."]);
  await go(page, "/?blind=1");
  check("... and at ?blind=1", (await again())[1], null);
  await page.uncheck("#blind");
  await idle(page);
  await choose(page, "lv", "3");
  await go(page, "/");
  check("blind mode switched off since: the locked model opens all the same", [await model(page), await page.isChecked("#blind"), says(await status(page), NOTHING_NEW)], [locked, false, true]);
  const count = (await log(page)).length;
  await go(page, "/?lv=9");
  check("... another one that the address names is shown and logged, as ever: with blind mode off nothing is held back", [(await model(page))[8], typeof (await model(page))[10], (await log(page)).slice(count)], [9, "number", ["seen after locking snv|400|2250|venetian|5||9"]]);
  await context.close();
});

// ---------------------------------------------------------------- never locked
section("never locked", async () => {
  const context = await newContext();
  const page = await go(context);
  const old = await newContext();
  const before = await go(old, "/", DEFAULTS);
  const fresh = await model(before);
  check("beer: as the version before opens it, nothing said or logged", [await model(page), await log(page), await status(page)], [fresh, [], ""]);
  await choose(page, "lv", "3");
  await reload(page);
  check("... after a change and a reload too", [await model(page), await log(page), await status(page)], [fresh, [], ""]);
  await go(page, "/?lv=4");
  check("beer with 4 LV: RMSEP 0.7921665930", (await model(page))[10].toFixed(10), "0.7921665930");
  await go(page, "/?blind=1&lv=4");
  check("?blind=1 starts blind mode where nothing was locked", [(await model(page))[10], await page.isChecked("#blind"), await log(page)], [null, true, []]);
  await old.close();
  await context.close();
});

// ---------------------------------------------------------------- exclusions, summaries
/** The blind-mode log replaced by the summary the page makes of it (offered when storage is full, which it need not be here). */
const summarise = async (page) => {
  await page.evaluate(() => {
    // Fill the storage of the site, so that the warning offers it.
    let chunk = "x".repeat(1 << 20);
    for (let i = 0; chunk.length; i++) {
      try {
        localStorage.setItem(`filler${i}`, chunk);
      } catch {
        chunk = chunk.slice(0, chunk.length >> 1);
      }
    }
  });
  await page.evaluate(() => ((document.getElementById("exclude-id").value = "C40"), document.getElementById("exclude-id-button").click()));
  const button = page.locator("#storage-warning button", { hasText: "Save analysis, then summarise" });
  await button.waitFor();
  const saved = page.waitForEvent("download");
  await button.click();
  await page.click("#ask-yes");
  await saved;
  await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("filler")).forEach((key) => localStorage.removeItem(key)));
  await page.waitForFunction(() => /^summary/.test(globalThis.patworksPage.state().exposures[0].key));
  await idle(page);
};
section("exclusions", async () => {
  let context = await newContext();
  let page = await go(context, "/?blind=1");
  await choose(page, "lv", "6");
  await click(page, "reveal");
  const six = await model(page);
  await choose(page, "lv", "3");
  await go(page, "/");
  check("locked at 6, another looked at since: 6", [await model(page), (await log(page)).length], [six, 2]);
  await choose(page, "lv", "3");
  await exclude(page, "C7");
  const [three, was] = [await model(page), await log(page)];
  await go(page, "/");
  check("... then C7 excluded at 3 LV: that model, seen here, and why", [await model(page), await log(page), says(await status(page), /^Beer did not open with the model locked here on .*6 LV.*\): the exclusions were changed since\. It opened with a model whose test results were seen here on .*3 LV, .*without C7\. Opening it showed nothing new\.$/)], [three, was, true]);
  check("... whose count comes from the log: neither a rule's nor chosen here", [says(await text(page, "tile-lv-note"), /^kept from the log; lowest RMSECV at \d+$/), says(await text(page, "code"), /\/\/ 3 latent variables, chosen as in the log\./)], [true, true]);
  await page.evaluate(() => document.querySelector("button.restore").click());
  await page.waitForFunction(() => !globalThis.patworksPage.state().excluded.length);
  await idle(page);
  await go(page, "/");
  check("... C7 restored: 6 again", (await model(page)).slice(8), six.slice(8));
  await context.close();

  // Leave-one-out has a fold less without a sample.
  context = await newContext();
  page = await go(context, "/?blind=1&cv=loo&lv=4");
  await click(page, "reveal");
  await exclude(page, "C7");
  const loo = await model(page);
  await choose(page, "lv", "2");
  await go(page, "/");
  check("leave-one-out locked, C7 excluded, another looked at: the locked settings without C7", await model(page), loo);
  await context.close();

  // With the version before, a reload logs its default as the last one seen.
  context = await newContext();
  page = await go(context, "/?blind=1&pre=msc&from=1100&lv=5", DEFAULTS);
  await click(page, "reveal");
  await exclude(page, "C7");
  const msc = await model(page);
  await go(page, "/", DEFAULTS);
  const logged = await log(page);
  await go(page, "/");
  check("locked, C7 excluded and reloaded with an earlier version: the locked settings without C7, not the default it logged last", [await model(page), await log(page), logged.at(-1).startsWith("seen after locking snv|400"), msc[0]], [msc, logged, true, "msc"]);
  await context.close();

  // Excluded while the test set was hidden again: no model without C7 was seen.
  context = await newContext();
  page = await go(context, "/?blind=1&pre=msc&lv=5");
  await click(page, "reveal");
  await exclude(page, "C7");
  await page.evaluate(() => {
    // (As if nothing had been shown since the lock: another device's record, say.)
    const key = "patworks-online:beer:logs:v4";
    const record = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...record, exposures: record.exposures.slice(0, 1) }));
  });
  await go(page, "/");
  check("no model without C7 was seen: the locked settings, held back, and why", [(await model(page)).map((v, i) => (i === 9 ? 0 : v)), says(await box(page), /: the exclusions were changed since\. Its test results were not seen here; lock it to see them\.$/)], [["msc", 400, 2250, "pls", null, "venetian", 5, 0, 5, 0, null, "C7"], true]);
  await context.close();
});

section("summaries", async () => {
  let context = await newContext();
  let page = await go(context, "/?blind=1&model=pcr&lv=6");
  await click(page, "reveal");
  const six = await model(page);
  for (const lv of ["2", "3", "5", "7", "8", "9", "10", "4"]) await choose(page, "lv", lv);
  const four = await model(page);
  await summarise(page);
  const summary = await log(page);
  check("the summary of the log names the model locked and the last one shown", summary.map((entry) => entry.replace(/^.*summary/, "summary").replace(/\|\d+\|\d+\|/, "|…|")), ["summary|locked|…|lock=snv|400|2250|venetian|5||6|m:pcr|seen=snv|400|2250|venetian|5||4|m:pcr"]);
  await go(page, "/");
  check("... it opens with the locked one, known only to be from before the summary", [await model(page), await log(page), says(await status(page), /^Beer opened with the model locked here before .*: SNV, 400–2250 nm, PCR with 6 principal components, venetian blinds \(5 folds\)\. /)], [six, summary, true]);
  await go(page, "/?model=pcr&lv=4");
  check("... and the other one counts as seen", [await model(page), await log(page)], [four, summary]);
  // An older page in between leaves it as it is.
  await go(page, "/?lv=2", DEFAULTS);
  await go(page, "/");
  check("... still, after an earlier version was used", await model(page), six);
  await context.close();

  // A summary an earlier version made names no model.
  context = await newContext();
  page = await go(context, "/?blind=1&pre=msc&lv=5", DEFAULTS);
  await click(page, "reveal");
  for (const lv of ["2", "3", "5", "7", "8", "9", "10", "4"]) await choose(page, "lv", lv);
  await summarise(page);
  const old = await log(page);
  await go(page, "/");
  check("summarised by an earlier version: the page's own settings, held back, as the log no longer says which was locked", [(await model(page)).slice(0, 2), (await model(page))[10], await log(page), says(await status(page), HELD), await box(page)], [["snv", 400], null, old, true, "Blind: test outcomes are hidden. The log no longer says which model was locked here (its entries were summarised). Test results of the model on screen were not seen here; lock it to see them."]);
  await go(page, "/", DEFAULTS);
  await go(page, "/");
  check("... and once a model was seen since: that one, with the same words", [typeof (await model(page))[10], says(await status(page), /^Beer: ?The log no longer says|^The log no longer says which model was locked here \(its entries were summarised\)\. Beer opened with a model whose test results were seen here on /)], ["number", true]);
  await context.close();
});

// ---------------------------------------------------------------- saved analyses
section("saved analyses", async () => {
  const context = await newContext();
  const page = await go(context, "/?blind=1&lv=2");
  const early = await save(page);
  await choose(page, "lv", "6");
  await click(page, "reveal");
  const six = await model(page);
  const shown = await save(page);
  const was = await log(page);
  await openAnalysis(page, early, "early.json");
  check("a file of one's own from before the lock: its model, held back; the study stays locked, nothing logged", [(await model(page)).slice(8, 11).map((v, i) => (i === 1 ? 0 : v)), await log(page), says(await box(page), /: another one was chosen\. Its test results were not seen here/)], [[2, 0, null], was, true]);
  await go(page, "/");
  check("... the locked model opens after it", [await model(page), await log(page)], [six, was]);
  // Blind mode off: the file switches it on, and is held back likewise.
  await page.uncheck("#blind");
  await idle(page);
  await openAnalysis(page, early, "early.json");
  check("... with blind mode off: on again, its model held back", [(await model(page))[10], await page.isChecked("#blind"), await log(page)], [null, true, was]);
  await go(page, "/");
  check("... the locked model opens after it too", [await model(page), await log(page)], [six, was]);
  // A model seen here, refused for want of storage.
  await go(page, "/?lv=8");
  await page.evaluate(() => (Storage.prototype.setItem = () => {
    throw new DOMException("full", "QuotaExceededError");
  }));
  const refused = JSON.parse(shown);
  refused.settings.excluded = [{ id: "C7", reason: "" }];
  await openAnalysis(page, Buffer.from(JSON.stringify(refused)), "full.json");
  await page.waitForFunction(() => /was not opened/.test(document.getElementById("file-status").textContent));
  await idle(page);
  check("a file refused for want of storage while a model is held back: that model again, held back still", [(await model(page))[8], (await model(page))[10], says(await box(page), /the address of the page names this one/)], [8, null, true]);
  await context.close();
  const other = await newContext();
  const theirs = await go(other, "/?blind=1");
  await openAnalysis(theirs, early, "early.json");
  check("in another browser, never locked: blind mode as in the file, hidden", [(await model(theirs))[10], await box(theirs)], [null, "Blind: test outcomes are hidden. Choose the model on the calibration data, then Lock and show test results. No test results seen yet."]);
  await openAnalysis(theirs, shown, "shown.json");
  await click(theirs, "reveal");
  await other.close();
});

// ---------------------------------------------------------------- files
/** Beer's spectra (every sixth point) as a file, with a column of batches or without. */
let source = null;
const spectra = async (batch) => {
  if (!source) {
    const context = await newContext();
    const page = await go(context);
    source = await page.evaluate(async () => {
      const pw = await import("./patworks.js");
      await pw.load();
      const { ids, roles, y, X, axis, cols } = await pw.datasets.load("beer");
      return { ids, roles, y: [...y], X: [...X], axis: [...axis], cols };
    });
    await context.close();
  }
  const { ids, roles, y, X, axis, cols } = source;
  const some = (_, j) => j % 6 === 0;
  return [["id", "role", ...(batch ? ["batch"] : []), "y", ...axis.filter(some)].join(","), ...ids.map((id, i) => [id, roles[i], ...(batch ? [batch(i, roles[i])] : []), y[i], ...X.slice(i * cols, (i + 1) * cols).filter(some)].join(","))].join("\n");
};
const WEEKS = (i, role) => (role === "test" ? `F${i % 3}` : "ABCDE"[i % 5]);
const numbers = (page) => page.evaluate(() => {
  const { batch, lv, rmsep } = globalThis.patworksPage.numbers();
  return [batch?.key ?? null, batch?.unit ?? null, lv, rmsep, document.getElementById("tile-rmsep").textContent];
});
section("files", async () => {
  const [plain, weeks] = [await spectra(), await spectra(WEEKS)];
  let context = await newContext();
  let page = await go(context);
  const beer = await model(page);
  await openCsv(page, plain, "plain.csv");
  await page.check("#blind");
  await idle(page);
  await choose(page, "model", "pcr");
  await choose(page, "cv-method", "contiguous");
  await click(page, "reveal");
  const [locked, was] = [await model(page), await log(page)];
  await go(page, "/");
  check("a file locked, then the page: beer as never locked", [await model(page), await log(page), await status(page)], [beer, [], ""]);
  const said = await openCsv(page, plain, "plain.csv");
  check("... the file: its locked model and result, nothing logged, said after what was opened", [await model(page), await log(page), says(said, /^Opened plain\.csv: .*\. It opened with the model locked here on .*PCR.*; opening it showed nothing new\. It stays on this device\.$/)], [locked, was, true]);
  await click(page, "study-beer");
  check("... back to beer: its settings do not come along", [await model(page), await log(page), await status(page)], [beer, [], "Back to the beer study."]);
  await context.close();

  // Batches, whole, every row equal (which no entry of the log says).
  context = await newContext();
  page = await go(context);
  await openCsv(page, weeks, "weeks.csv");
  await page.check("#blind");
  await idle(page);
  await choose(page, "lv", "3");
  await choose(page, "batch-unit", "row");
  await click(page, "reveal");
  const three = [await numbers(page), await log(page)];
  await choose(page, "lv", "5");
  await go(page, "/");
  const opened = await openCsv(page, weeks, "weeks.csv");
  check("batches kept whole, locked with every row equal, another looked at since: the locked one, in that unit", [await numbers(page), (await log(page)).length, says(opened, /It opened with the model locked here on [^.]*\. Its test results were seen then; opening it showed nothing new\. It stays on/)], [three[0], 2, true]);
  await page.evaluate(() => Object.keys(localStorage).filter((key) => key.endsWith(":locked-how:v1")).forEach((key) => localStorage.removeItem(key)));
  await go(page, "/");
  check("... where the unit was not kept: every batch equal, and said", [says(await openCsv(page, weeks, "weeks.csv"), /Its errors are given with every batch equal; the log's own words say how they were given then\./), (await numbers(page)).slice(0, 3)], [true, [three[0][0], "batch", 3]]);
  await context.close();

  // The file read with other batches in its column.
  context = await newContext();
  page = await go(context);
  await openCsv(page, plain, "given.csv");
  await page.check("#blind");
  await idle(page);
  await choose(page, "lv", "3");
  await click(page, "reveal");
  const without = await numbers(page);
  await give(page, "4");
  await click(page, "reveal");
  const given = [await numbers(page), await log(page)];
  await go(page, "/");
  check("locked last with batches given in the page: the last one seen without them opens, and why", [says(await openCsv(page, plain, "given.csv"), /It did not open with the model locked here on .*\): that one had batches that were given in the page\. It opened with a model whose test results were seen here on /), await numbers(page), await log(page)], [true, without, given[1]]);
  await give(page, "4");
  check("... the same batches given again: that model, shown", [await numbers(page), (await log(page)).slice(given[1].length).filter((entry) => !entry.endsWith(given[0][0]))], [given[0], []]);
  await context.close();

  context = await newContext();
  page = await go(context);
  await openCsv(page, plain, "given.csv");
  await give(page, "4");
  await page.check("#blind");
  await idle(page);
  await click(page, "reveal");
  const only = [await numbers(page), await log(page)];
  await go(page, "/");
  await openCsv(page, plain, "given.csv");
  check("... nothing else was seen: held back, and why", [(await numbers(page))[4], says(await box(page), /: that one had batches that were given in the page\. Its test results were not seen here/), await log(page)], ["hidden", true, only[1]]);
  await give(page, "4");
  check("... until the same batches are given again", [await numbers(page), await log(page)], [only[0], only[1]]);
  await give(page, "5");
  check("... others: held back", [(await numbers(page))[4], await log(page)], ["hidden", only[1]]);
  await context.close();
});
/** Batches of `length` rows each, given in the page. */
const give = async (page, length) => {
  if (await page.isVisible("#batch-offer")) await page.click("#batch-offer");
  await page.selectOption("#batch-source", "runs");
  await page.fill("#batch-given", length);
  await page.press("#batch-given", "Enter");
  await page.click("#batch-apply");
  await page.waitForFunction(() => document.getElementById("batch-panel").hidden);
  await idle(page);
};

// ---------------------------------------------------------------- hidden on opening by the version before
section("hidden on opening", async () => {
  const weeks = await spectra(WEEKS);
  const record = (page) => page.evaluate(() => Object.entries(localStorage).filter(([key]) => /^patworks-online:csv-.*:(logs:v4|hidden-on-opening:v1)$/.test(key)).map(([key, raw]) => (key.endsWith("logs:v4") ? [JSON.parse(raw).blind, JSON.parse(raw).revealed] : "the key")).sort((a, b) => (a === "the key") - (b === "the key")));
  /** A study with batches, locked and then hidden by the version before as it opened it (its last model is not one it can build). */
  const hidden = async () => {
    const context = await newContext();
    const page = await go(context, "/", HIDES ?? here);
    await openCsv(page, weeks, "weeks.csv");
    await page.check("#blind");
    await idle(page);
    await choose(page, "lv", "2");
    await click(page, "reveal");
    const locked = [await numbers(page), await log(page)];
    await give(page, "4");
    // (These batches split the column's: a reason is asked for.)
    await page.fill("#batch-reason", "the week");
    await page.press("#batch-reason", "Enter");
    await page.waitForFunction((n) => globalThis.patworksPage.state().exposures.length > n, locked[1].length);
    await idle(page);
    await choose(page, "lv", "4"); // (with the column's batches, as the file opens, no model that was seen)
    const was = await log(page);
    if (HIDES) {
      await go(page, "/", HIDES);
      await openCsv(page, weeks, "weeks.csv");
    } else await hide(page, (exposures) => exposures.at(-1).seq);
    return { context, page, locked, was };
  };
  /** The study's record as that page left it: hidden, and the key with the newest entry of the moment it did that. */
  const hide = async (page, seqOf) => {
    await page.goto(`${origin}/sw.js`);
    await page.evaluate((take) => {
      const name = Object.keys(localStorage).find((key) => /^patworks-online:csv-.*:logs:v4$/.test(key));
      const record = JSON.parse(localStorage.getItem(name));
      localStorage.setItem(name, JSON.stringify({ ...record, revealed: false, blindGen: record.blindGen + 1, version: record.version + 1 }));
      const study = name.slice(0, -":logs:v4".length);
      localStorage.setItem(`${study}:hidden-on-opening:v1`, JSON.stringify({ seq: new Function(`return ${take}`)()(record.exposures) }));
      localStorage.removeItem(`${study}:locked-how:v1`);
    }, String(seqOf));
  };
  {
    const { context, page, locked, was } = await hidden();
    check("(the version before hides a locked study whose last model had other batches)", await record(page), [[true, false], "the key"]);
    await go(page, "/");
    const said = await openCsv(page, weeks, "weeks.csv");
    check("this one opens it with the locked model and its result, nothing logged", [await numbers(page), await log(page), says(said, /It opened with the model locked here on /), locked[1].length], [locked[0], was, true, 1]);
    check("... and the record says that itself now", await record(page), [[true, true]]);
    await click(page, "reblind");
    await go(page, "/");
    await openCsv(page, weeks, "weeks.csv");
    check("... Blind again after that: hidden, and it stays", [(await numbers(page))[4], await record(page)], ["hidden", [[true, false]]]);
    await context.close();
  }
  {
    const { context, page } = await hidden();
    // The person, with that version: Lock, then Blind again.
    if (!HIDES) {
      await go(page, "/");
      await openCsv(page, weeks, "weeks.csv");
      await choose(page, "lv", "5");
      await click(page, "reblind");
    }
    await click(page, "reveal");
    await click(page, "reblind");
    const was = await log(page);
    if (!HIDES) await hide(page, (exposures) => exposures.at(-2).seq);
    check("(locked and hidden again by the person with that version: its key is still there)", await record(page), [[true, false], "the key"]);
    await go(page, "/");
    await openCsv(page, weeks, "weeks.csv");
    check("hidden by the person after a lock that came later: it stays hidden", [(await numbers(page))[4], await log(page), says(await box(page), /Choose the model on the calibration data, then Lock/)], ["hidden", was, true]);
    await context.close();
  }
  {
    const { context, page } = await hidden();
    await go(page, "/");
    await openCsv(page, weeks, "weeks.csv");
    // Blind again while the record's lock is held elsewhere, so before anything is written.
    const key = await page.evaluate(() => Object.keys(localStorage).find((name) => /^patworks-online:csv-.*:logs:v4$/.test(name)).slice("patworks-online:".length, -":logs:v4".length));
    const holder = await context.newPage();
    await holder.goto(`${origin}/sw.js`);
    await holder.evaluate((name) => new Promise((held) => void navigator.locks.request(`patworks-online:${name}`, () => (held(), new Promise((release) => (globalThis.release = release))))), key);
    const shown = (await numbers(page))[4];
    await page.evaluate(() => document.getElementById("reblind").click());
    await page.goto(`${origin}/`);
    await holder.evaluate(() => globalThis.release());
    await ready(page);
    await openCsv(page, weeks, "weeks.csv");
    check("Blind again, and the tab reloaded before its turn to write: hidden", [/\d/.test(shown), (await numbers(page))[4]], [true, "hidden"]);
    await context.close();
  }
  {
    const { context, page } = await hidden();
    await page.goto(`${origin}/sw.js`);
    await page.evaluate(() => Object.keys(localStorage).filter((key) => key.endsWith(":hidden-on-opening:v1")).forEach((key) => localStorage.removeItem(key)));
    await go(page, "/");
    await openCsv(page, weeks, "weeks.csv");
    check("without that key no one can tell: hidden", (await numbers(page))[4], "hidden");
    await context.close();
  }
});

// ---------------------------------------------------------------- splits
/** A split of the study on screen, with 15 test samples. */
const applySplit = async (page) => {
  if (!(await page.isVisible("#split-test"))) await page.click("#split-toggle");
  await page.waitForSelector("#split-test");
  if (await page.isVisible("#split-replace")) await page.check("#split-replace");
  await page.fill("#split-test", "15");
  await page.dispatchEvent("#split-test", "change");
  await page.click("#split-preview");
  await page.waitForSelector("#split-apply:not([hidden])");
  if (await page.isVisible("#split-confirm")) await page.check("#split-confirm");
  await page.click("#split-apply");
  await page.waitForFunction(() => /^Split applied/.test(document.getElementById("split-status").textContent), null, { timeout: 30000 });
  await idle(page);
};
section("splits", async () => {
  const context = await newContext();
  const page = await go(context, "/?blind=1");
  await choose(page, "lv", "6");
  await click(page, "reveal");
  const roles = [await model(page), await log(page)];
  const apply = () => applySplit(page);
  await go(page, "/");
  await apply();
  check("a split of a locked study: the settings go on, hidden; what was said of the roles left is gone", [(await model(page))[8], (await model(page))[10], await status(page), / It opened with/.test(await text(page, "split-status"))], [6, null, "", false]);
  await choose(page, "pre-scatter", "msc");
  await choose(page, "lv", "2");
  await click(page, "reveal");
  const split = [await model(page), await log(page)];
  await reload(page);
  check("... locked: the split opens with its own locked model", [await model(page), await log(page), says(await status(page), NOTHING_NEW)], [...split, true]);
  if (!(await page.isVisible("#split-restore"))) await page.click("#split-toggle");
  await page.waitForSelector("#split-restore");
  if (await page.isVisible("#split-confirm")) await page.check("#split-confirm");
  await page.click("#split-restore");
  await page.waitForFunction(() => /^The file's roles are back/.test(document.getElementById("split-status").textContent), null, { timeout: 30000 });
  await idle(page);
  check("... the published roles again: with theirs, said in the card", [await model(page), await log(page), says(await text(page, "split-status"), /It opened with the model locked here on .*6 LV/)], [...roles, true]);
  await apply();
  check("... and the split again: with its own", [await model(page), (await log(page)).slice(0, split[1].length), says(await text(page, "split-status"), /It opened with the model locked here on .*MSC.*2 LV/)], [...split, true]);
  await context.close();
});

/** How the page says that the number of components was chosen: the tile, the code and the recipe. */
const chosen = async (page) => [(await text(page, "tile-lv-note")).split(";")[0], /\/\/ \d+ latent variables?, chosen (.*)\./.exec(await text(page, "code"))?.[1] ?? null, /"selection": "([^"]*)"/.exec(await text(page, "recipe"))?.[1] ?? null];
const KEPT = ["kept from the log", "as in the log", "kept from the blind-mode log"];
const BY_HAND = ["set by you", "by hand", "fixed by hand"];
section("a count kept from the log", async () => {
  const context = await newContext();
  await context.addInitScript(() => {
    const kept = sessionStorage.getItem("hot");
    window.claude = { hot: { data: kept ? JSON.parse(kept) : undefined, snapshot: (take) => sessionStorage.setItem("hot", JSON.stringify(take())) } };
  });
  const page = await go(context, "/?blind=1&pre=msc&lv=5", DEFAULTS);
  await click(page, "reveal");
  await page.evaluate(() => sessionStorage.removeItem("hot"));
  await go(page, "/");
  check("locked with an earlier version: the count comes from the log", [(await model(page))[8], await chosen(page)], [5, KEPT]);
  await reload(page);
  check("... after a hot reload too", [(await model(page))[8], await chosen(page)], [5, KEPT]);
  const file = await save(page);
  check("... its saved analysis says so, beside the count", [JSON.parse(file).settings.lv, JSON.parse(file).settings.lvKept], [5, true]);
  await applySplit(page);
  check("... a split keeps the settings, and where the count is from", [(await model(page))[8], (await model(page))[10], await chosen(page)], [5, null, KEPT]);
  await choose(page, "lv", "4");
  await choose(page, "lv", "5");
  check("... chosen here since: by hand", await chosen(page), BY_HAND);
  const byHand = await save(page);
  check("... and in the file", "lvKept" in JSON.parse(byHand).settings, false);
  await context.close();
  const other = await newContext();
  const theirs = await go(other);
  await openAnalysis(theirs, file, "kept.json");
  check("the saved analysis opened in another browser: from the log", [(await model(theirs))[8], await chosen(theirs)], [5, KEPT]);
  await choose(theirs, "lv", "3");
  check("... another count chosen: by hand", await chosen(theirs), BY_HAND);
  await other.close();
  // The Model checks card, of a check run with it.
  const third = await newContext();
  const lowest = await go(third, "/?blind=1", DEFAULTS);
  await click(lowest, "reveal");
  await go(lowest, "/");
  await lowest.click("#checks-panel > summary");
  await lowest.selectOption("#perm-count", "99");
  await lowest.click("#perm-run");
  await lowest.waitForFunction(() => document.getElementById("perm-text").textContent, null, { timeout: 60000 });
  await choose(lowest, "lv", "auto");
  check("a permutation test of it, the same count then chosen by the rule: its note says how it was chosen", says(await text(lowest, "check-perm-stale"), / with the count chosen as in the log; it is now chosen by the lowest RMSECV, /), true);
  await third.close();
});

// ---------------------------------------------------------------- the Calibration transfer card
section("calibration transfer", async () => {
  const context = await newContext();
  const page = await go(context, "/?blind=1&lv=6");
  await click(page, "reveal");
  await go(page, "/?lv=8");
  const was = await log(page);
  const done = async () => {
    await page.waitForFunction(() => !document.body.dataset.transfer && !globalThis.patworksTransfer.running(), null, { timeout: 60000 });
    for (let i = 0; i < 2; i++) await page.evaluate(() => globalThis.patworksTransfer.scored().then(() => new Promise((next) => setTimeout(next, 50))));
  };
  const run = async () => {
    await click(page, "transfer-run");
    await done();
  };
  /** Of each row of the table: its RMSEP and bias. Then the measured values of test rows in the predictions file, and whether the text says that they are hidden. */
  const card = () =>
    page.evaluate(() => {
      const kinds = [...document.querySelectorAll("#transfer-table tbody tr")].map((tr) => [...tr.children].slice(2).map((td) => (td.textContent === "hidden (blind)" ? "hidden" : /^-?\d+\.\d{4}$/.test(td.textContent) && td.title ? "number" : td.textContent)).join());
      const { predictionsCsv, stale, rmsep } = globalThis.patworksTransfer.result();
      const measured = predictionsCsv.trim().split("\n").slice(1).map((line) => line.split(",")).filter((row) => row[1] === "test").map((row) => row[4]);
      return [kinds, measured.filter(Boolean).length, stale, rmsep !== null, /until you lock that model, whose test results were not seen here/.test(document.getElementById("transfer-text").textContent)];
    });
  const [HIDDEN, SHOWN] = [["hidden,hidden", "hidden,hidden", "hidden,hidden"], ["number,number", "number,number", "number,number"]];
  await page.click("#transfer-panel > summary");
  await page.waitForFunction(() => globalThis.patworksTransfer);
  await page.click("#transfer-example");
  await done();
  await run();
  check("run for a model whose test results are held back: hidden, not computed", [await card(), await log(page)], [[HIDDEN, 0, false, false, false], was]);
  await choose(page, "lv", "6");
  await done();
  check("... then the locked model chosen: that result stays hidden, says why, and nothing is logged", [typeof (await model(page))[10], await card(), await log(page)], ["number", [HIDDEN, 0, true, false, true], was]);
  await run();
  const seen = (await log(page)).slice(was.length);
  check("... run for the locked one: shown, and logged for that model", [await card(), seen.length, says(seen[0] ?? "", /^seen after locking snv\|400\|2250\|venetian\|5\|\|6\|transfer:[0-9a-f]{8}$/)], [[SHOWN, 20, false, true, false], 1, true]);
  await choose(page, "lv", "8");
  await run();
  await choose(page, "lv", "6");
  await choose(page, "lv", "8");
  check("... the other one again: hidden", [await card(), (await log(page)).slice(was.length)], [[HIDDEN, 0, false, false, false], seen]);
  await click(page, "reveal");
  await done();
  check("... until it is locked: shown, and logged after the lock", [await card(), (await log(page)).slice(was.length + 1).map((entry) => entry.replace(/:[0-9a-f]{8}$/, ""))], [[SHOWN, 20, false, true, false], ["locked snv|400|2250|venetian|5||8", "seen after locking snv|400|2250|venetian|5||8|transfer"]]);
  await context.close();
});

// ---------------------------------------------------------------- tabs, hot reload, offline, the room
section("tabs", async () => {
  const context = await newContext();
  const page = await go(context, "/?blind=1");
  await choose(page, "lv", "6");
  await click(page, "reveal");
  const other = await go(context, "/?lv=8");
  const held = (await model(other))[10];
  await choose(page, "lv", "8");
  const shown = await model(page);
  await other.waitForFunction(() => globalThis.patworksPage.numbers()?.rmsep != null, null, { timeout: 10000 }).catch(() => {});
  await idle(other);
  check("a model held back in one tab and shown in another: shown in both, logged once", [held, await model(other), await log(other)], [null, shown, ["locked snv|400|2250|venetian|5||6", "seen after locking snv|400|2250|venetian|5||8"]]);
  await choose(other, "lv", "3");
  await page.uncheck("#blind");
  await idle(page);
  await other.waitForFunction(() => !globalThis.patworksPage.state().blind, null, { timeout: 10000 }).catch(() => {});
  await idle(other);
  check("... blind mode off in the one: the other follows", [await other.isChecked("#blind"), typeof (await model(other))[10]], [false, "number"]);
  await context.close();
});
section("tabs hidden and shown again", async () => {
  for (const [who, blinds] of [["this tab", (page) => page], ["the other tab", (_, other) => other]]) {
    const context = await newContext();
    const page = await go(context, "/?blind=1&lv=6");
    await click(page, "reveal");
    await go(page, "/");
    const [six, was] = [await model(page), await log(page)];
    const other = await go(context, "/");
    await click(blinds(page, other), "reblind");
    await page.waitForFunction(() => globalThis.patworksPage.numbers().rmsep === null, null, { timeout: 10000 });
    check(`(Blind again in ${who}: hidden, nothing logged)`, [(await model(page))[10], await log(page)], [null, was]);
    await choose(other, "lv", "8");
    await click(other, "reveal");
    await page.waitForFunction(() => globalThis.patworksPage.numbers().rmsep !== null, null, { timeout: 10000 });
    await page.waitForFunction((n) => globalThis.patworksPage.state().exposures.length > n, was.length + 1, { timeout: 5000 }).catch(() => {});
    await idle(page);
    check("... another model locked in the other tab: the one here is shown anew, and logged", [await model(page), await log(page)], [six, [...was, "locked snv|400|2250|venetian|5||8", "seen after locking snv|400|2250|venetian|5||6"]]);
    await context.close();
  }
});
section("a reload that brings its own settings", async () => {
  const context = await newContext();
  await context.addInitScript(() => {
    const kept = sessionStorage.getItem("hot");
    window.claude = { hot: { data: kept ? JSON.parse(kept) : undefined, snapshot: (take) => sessionStorage.setItem("hot", JSON.stringify(take())) } };
  });
  const page = await go(context, "/?blind=1");
  await choose(page, "model", "pcr");
  await choose(page, "lv", "6");
  await click(page, "reveal");
  const locked = await model(page);
  await page.evaluate(() => sessionStorage.removeItem("hot"));
  await go(page, "/");
  const opened = await model(page);
  await go(page, "/");
  check("the locked model opens, and a hot reload keeps it", [opened, await model(page), (await log(page)).length], [locked, locked, 1]);
  await context.close();
});
section("a rule that cannot be loaded", async () => {
  const context = await newContext();
  const page = await go(context, "/?blind=1&lv=vandervoet");
  await click(page, "reveal");
  const [locked, was] = [await model(page), await log(page)];
  const logged = errors.length;
  await context.route("**/pkg/patworks_extra*", (route) => route.abort());
  await go(page, "/");
  check("locked with the van der Voet rule, opened where its part of the engine does not load: that model, by its count", [await model(page), await log(page), says(await text(page, "tile-lv-note"), /^kept from the log; /), await page.isVisible("#error")], [locked, was, true, false]);
  errors.splice(logged, errors.length, ...errors.slice(logged).filter((words) => !/ERR_FAILED|Failed to load resource/.test(words))); // the module refused
  await context.close();
});
section("the room", async () => {
  for (const [width, height] of [[375, 812], [744, 1133], [1024, 768], [1366, 1024]]) {
    for (const wider of [false, true]) {
      const context = await newContext({ viewport: { width, height } });
      const page = await go(context, "/?blind=1");
      await choose(page, "lv", "6");
      await click(page, "reveal");
      await go(page, "/?lv=8");
      if (wider) await page.addStyleTag({ content: "* { letter-spacing: 0.05em; }" });
      const place = () => page.evaluate(() => ["exclude-id-button", "tile-rmsecv", "blind-log-list", "reblind"].map((id) => Math.round(document.getElementById(id).getBoundingClientRect().top + scrollY)));
      const places = [await place()];
      for (const lv of ["6", "5", "6", "8"]) {
        await choose(page, "lv", lv);
        places.push(await place());
      }
      check(`${width} px${wider ? ", wider letters" : ""}: a result held back, shown or held back again moves nothing below the box`, new Set(places.map(String)).size === 1 || places);
      await context.close();
    }
  }
});

for (const [name, run] of sections) {
  if (option("only") && !option("only").split(",").includes(name)) continue;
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
console.log("Reopening checks passed.");
