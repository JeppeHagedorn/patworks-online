#!/usr/bin/env node
// Files and spectra that the page once refused without a reason, or opened
// without saying enough, in a browser:
//   - a saved analysis of a format later than this page reads: how to open it;
//   - a file whose test set is hidden while it is read with other columns
//     (a record under its key with "~read-…", written here as the page keeps
//     one): it opens hidden, its log says so, a lock shows its own results
//     only, and the Monitoring view hides its references.
//
//   NODE_PATH=$(npm root -g) node tools/check_gaps_page.mjs [--browser=webkit] [--only=<words of a section>]
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { launchBrowser, servePage } from "./page_browser.mjs";
import { synthetic } from "./page_fixtures.mjs";
import { applySplitCard, idle } from "./saved_analyses.mjs";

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

const newContext = (options = {}) => browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true, acceptDownloads: true, serviceWorkers: "block", ...options });
const watched = async (context) => {
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  return page;
};
/** A page in `context`, at rest after its first fit. */
const go = async (context, query = "/") => {
  const page = await watched(context);
  await page.goto(`${origin}${query}`);
  await page.waitForFunction(() => globalThis.patworksPage?.engine().worker && globalThis.patworksPage.engine().drawn > 0, null, { timeout: 60000 });
  await idle(page);
  return page;
};
const save = async (page) => {
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#analysis-save")]);
  return JSON.parse(readFileSync(await download.path(), "utf8"));
};
/** Open a saved analysis: what the page says of it. */
const openAnalysis = async (page, saved, name) => {
  await page.setInputFiles("#analysis-open", { name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(saved)) });
  await page.waitForFunction((file) => document.getElementById("file-status").textContent.includes(file) && !document.body.dataset.busy, name, { timeout: 60000 });
  await idle(page);
  return page.textContent("#file-status");
};
const openCsv = async (page, content, name) => {
  await page.setInputFiles("#spectra-open", { name, mimeType: "text/csv", buffer: Buffer.from(content) });
  await page.waitForFunction((file) => document.getElementById("file-status").textContent.startsWith(`Opened ${file}`) && !document.body.dataset.busy, name, { timeout: 60000 });
  await idle(page);
  return page.textContent("#file-status");
};
const click = async (page, id) => {
  await page.evaluate((name) => document.getElementById(name).click(), id);
  await idle(page);
};
/** The model on screen, its log and its study, to see that nothing changed. */
const whole = (page) =>
  page.evaluate(() => JSON.stringify([globalThis.patworksPage.state(), globalThis.patworksPage.numbers(), Object.entries(localStorage).sort()]));

// ---------------------------------------------------------------- a later format
section("later formats", async () => {
  const context = await newContext();
  const page = await go(context, "/?lv=4");
  const saved = await save(page);
  check("the page still writes version 1 for beer, SNV and PLS", saved.version, 1);
  const before = await whole(page);
  for (const version of [5, 6]) {
    const later = { ...saved, version, requires: ["responses"], records: [], analyses: [], current: 0 };
    check(
      `a file of format ${version} is not opened, and the page says how to open it`,
      await openAnalysis(page, later, `later-${version}.json`),
      `later-${version}.json was saved by a newer version of this page (format ${version}). Open it with the page online, so that it updates; nothing changed.`,
    );
  }
  check("... and nothing changed", (await whole(page)) === before);
  check("what is no format at all is refused as before", [
    await openAnalysis(page, { ...saved, version: "5" }, "text.json"),
    await openAnalysis(page, { ...saved, version: 4.5 }, "between.json"),
    await openAnalysis(page, { ...saved, schema: "another", version: 5 }, "another.json"),
  ], ["text", "between", "another"].map((name) => `${name}.json is not a saved analysis of a version this page reads.`));
  await context.close();
});

// ---------------------------------------------------------------- the same file with other columns
/** 24 calibration and 8 test spectra of 40 points, made up. */
const table = (() => {
  const axis = Array.from({ length: 40 }, (_, k) => 1100 + 10 * k);
  const { y, rows } = synthetic({ count: 32, axis, seed: 20261224 });
  return `${["id", "role", "made-up content (%)", ...axis].join(",")}\n${rows.map((row, i) => [`M${i + 1}`, i % 4 === 3 ? "test" : "calibration", y[i], ...row.map((v) => v.toFixed(5))].join(",")).join("\n")}\n`;
})();
const READ = { a: `~read-${"a".repeat(16)}`, b: `~read-${"b".repeat(16)}` };
const HIDDEN = "opened with its test results hidden, as they are with other columns of the file";
/** Put a record in storage as records.js writes one. */
const putRecord = (page, key, record) =>
  page.evaluate(([name, value]) => localStorage.setItem(`patworks-online:${name}:logs:v4`, JSON.stringify(value)), [key, { v: 4, schema: 5, name: "made-up.csv", generation: 0, version: 1, resetAt: null, audit: true, blind: true, revealed: false, blindGen: 1, exposures: [], curation: [], ...record }]);
/** What the page shows of the blind state: hidden, the test error, its own log, whether results count as seen; and what is stored of it. */
const blindness = (page) =>
  page.evaluate(() => {
    const state = globalThis.patworksPage.state();
    const { key, seen } = globalThis.patworksPage.split();
    const stored = JSON.parse(localStorage.getItem(`patworks-online:${key}:logs:v4`) ?? "null");
    return { hidden: state.blind && !state.revealed, tile: /\d/.test(document.getElementById("tile-rmsep").textContent), log: state.exposures.map((entry) => entry.how), seen, stored: stored && [stored.blind, stored.revealed, stored.exposures.map((entry) => entry.how)] };
  });
const OPENED_HIDDEN = { hidden: true, tile: false, log: [HIDDEN], seen: false, stored: [true, false, [HIDDEN]] };

section("other columns of a file", async () => {
  const context = await newContext();
  const page = await go(context);
  await openCsv(page, table, "made-up.csv");
  const file = await page.evaluate(() => globalThis.patworksPage.split().key);
  check("the file has its plain key", /^csv-[0-9a-f]{16}$/.test(file));
  check("it opens as ever: its test results are shown, and nothing is logged", await blindness(page).then(({ hidden, tile, log }) => [hidden, tile, log]), [false, true, []]);
  await context.close();

  /** A browser that holds these records, with the file opened. */
  const opened = async (records) => {
    const own = await newContext();
    const tab = await go(own);
    for (const [key, record] of Object.entries(records)) await putRecord(tab, `${file}${key}`, record);
    await openCsv(tab, table, "made-up.csv");
    return tab;
  };

  const hidden = await opened({ [READ.a]: {} });
  check("hidden with other columns: it opens hidden, its log says so and is stored, and no result counts as seen", await blindness(hidden), OPENED_HIDDEN);
  check("... the blind mode box shows the line", (await hidden.textContent("#blind-status")).includes(`made-up.csv: ${HIDDEN}, `));
  check("... and it offers the lock", await hidden.isVisible("#reveal"));
  await hidden.evaluate(() => ((document.getElementById("exclude-id").value = "M1"), document.getElementById("exclude-id-button").click()));
  await hidden.waitForFunction(() => globalThis.patworksPage.state().excluded.length === 1);
  await idle(hidden);
  check("... an exclusion made now is not logged as decided after test results were seen", await hidden.evaluate(() => [globalThis.patworksPage.state().curationLog.map((entry) => entry.testSeen), globalThis.patworksPage.state().exposures.length]), [[false], 1]);
  await hidden.evaluate(() => (document.getElementById("script").value = "1"));
  await hidden.click("#script-run");
  await hidden.waitForFunction(() => globalThis.patworksPage.state().exposures.length === 2);
  await idle(hidden);
  const readA = () => hidden.evaluate((key) => ((record) => [record.blind, record.revealed, record.exposures.map((entry) => entry.how)])(JSON.parse(localStorage.getItem(`patworks-online:${key}:logs:v4`))), `${file}${READ.a}`);
  const RUN = "script run while blind (a script can read test results)";
  check("a script run now, which can read the whole file, is in the log of both", [(await blindness(hidden)).log, await readA()], [[HIDDEN, RUN], [true, false, [RUN]]]);
  const file2 = await save(hidden);
  check("a file saved now is blind, holds the line and no test result", [file2.blind.blind, file2.blind.revealed, file2.blind.exposures[0].how, Object.hasOwn(file2.results, "rmsep")], [true, false, HIDDEN, false]);
  check("... and opens again here", /all \d+ saved predictions match/.test(await openAnalysis(hidden, file2, "again.json")));
  await click(hidden, "reveal");
  const locked = await blindness(hidden);
  check("a lock shows the results of these columns", [locked.hidden, locked.tile, locked.stored.slice(0, 2)], [false, true, [true, true]]);
  check("... and leaves the other ones hidden", (await readA()).slice(0, 2), [true, false]);
  await click(hidden, "study-beer");
  check("beer is not hidden", (await blindness(hidden)).hidden, false);
  await openCsv(hidden, table, "made-up.csv");
  const back = await blindness(hidden);
  check("opened again, it is locked still, with its results and no new entry", [back.hidden, back.tile, back.log.length], [false, true, locked.log.length]);
  await hidden.context().close();

  // The split in use decides for each choice of columns.
  const applied = (seq, action = "split applied") => ({ at: new Date(1766534400000 + seq * 1000).toISOString(), seq, action, reason: "", testSeen: false, split: { method: "duplex", space: "file", count: 22, testIds: [`M${seq}`], notCandidates: [], scale: false } });
  const digest = (page_, seq) => page_.evaluate(async (text) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16), JSON.stringify([`M${seq}`]));
  const probe = await go(await newContext());
  const [one, two] = [`~split-${await digest(probe, 1)}`, `~split-${await digest(probe, 2)}`];
  await probe.context().close();
  const open = { blind: false, audit: false, blindGen: 0 };
  for (const [what, records, wanted] of [
    ["a split with other columns is hidden", { [`${READ.a}${one}`]: { schema: 6, curation: [applied(1)] } }, true],
    ["... also when a later split with yet other columns is not", { [`${READ.a}${one}`]: { schema: 6, curation: [applied(1)] }, [`${READ.b}${two}`]: { ...open, schema: 6, curation: [applied(2)] } }, true],
    ["a hidden split with other columns that was left does not count", { [`${READ.a}${one}`]: { schema: 6, curation: [applied(1), applied(1, "split left")].map((entry, i) => ({ ...entry, seq: i + 1 })) } }, false],
    ["other columns that were locked do not count", { [READ.a]: { revealed: true } }, false],
    ["other columns without blind mode do not count", { [READ.a]: open }, false],
    ["the results shown before blind mode was used with other columns are hidden all the same", { "": open, [READ.b]: {} }, true],
    ["one locked with these columns stays locked", { "": { revealed: true }, [READ.b]: {} }, false],
  ]) {
    const tab = await opened(records);
    const now = await blindness(tab);
    check(what, [now.hidden, now.tile, now.log.includes(HIDDEN)], [wanted, !wanted, wanted]);
    // The Monitoring view, asked for the same file, in the same browser.
    if (!(records[""]?.revealed)) {
      const view = await watched(tab.context());
      // (What it finds in the records alone: the page's own record of this file is taken away.)
      await tab.evaluate((key) => (localStorage.removeItem(`patworks-online:${key}:logs:v4`), sessionStorage.clear()), file);
      await view.goto(`${origin}/monitor.html`);
      await view.waitForFunction(() => globalThis.patworksMonitor);
      await view.setInputFiles("#seq-files", { name: "made-up.csv", mimeType: "text/csv", buffer: Buffer.from(table) });
      await view.waitForFunction(() => /32 spectra|spectra of/.test(document.getElementById("seq-source").textContent) && !document.body.dataset.busy, null, { timeout: 60000 });
      check(`... and the Monitoring view ${wanted ? "keeps its references hidden" : "shows its references"}`, [await view.isDisabled("#seq-blind"), /blind in the workbench/.test(await view.textContent("#seq-blind-note"))], [wanted, wanted]);
    }
    await tab.context().close();
  }

  // A split in use for these columns waits while the file's own test rows are hidden with others.
  const split = await opened({});
  await click(split, "split-toggle");
  await split.waitForFunction(() => globalThis.patworksPage.split().card);
  if (await split.isVisible("#split-replace")) await split.check("#split-replace");
  await split.fill("#split-test", "8");
  await split.click("#split-preview");
  await applySplitCard(split, { blind: false });
  const own = await split.evaluate(() => globalThis.patworksPage.split().key);
  await putRecord(split, `${file}${READ.a}`, {});
  await click(split, "study-beer");
  await openCsv(split, table, "made-up.csv");
  check("a split waits while the file's own test rows are hidden with other columns", [own === file, await split.evaluate(() => globalThis.patworksPage.split().key), (await blindness(split)).hidden], [false, file, true]);
  await click(split, "reveal");
  await split.waitForFunction((key) => globalThis.patworksPage.split().key === key, own);
  await idle(split);
  const resumed = await blindness(split);
  check("... once they are locked with these columns it is back, and hidden too", [resumed.hidden, resumed.tile, resumed.log.at(-1)], [true, false, HIDDEN]);
  await split.context().close();
});

for (const [name, run] of sections) {
  if (!name.includes(only)) continue;
  console.log(`\n${name}`);
  try {
    await run();
  } catch (error) {
    check(`${name}: went to its end`, error.stack, "");
  }
}
console.log("");
check("no page logged an error", errors, []);
await browser.close();
close();
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("Files and gaps in the page: all checks passed.");
