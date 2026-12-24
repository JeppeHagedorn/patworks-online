#!/usr/bin/env node
// Files and spectra that the page once refused without a reason, or opened
// without saying enough, in a browser:
//   - a saved analysis of a format later than this page reads: how to open it.
//
//   NODE_PATH=$(npm root -g) node tools/check_gaps_page.mjs [--browser=webkit] [--only=<words of a section>]
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { launchBrowser, servePage } from "./page_browser.mjs";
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
