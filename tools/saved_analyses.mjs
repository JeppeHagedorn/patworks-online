// Working the page for the frozen saved analyses, shared by the script that
// writes them (make_saved_analyses.mjs) and the check that opens them
// (check_saved_analyses.mjs).

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

/** Wait until nothing is being computed. */
export const idle = (page) => page.waitForFunction(() => globalThis.patworksPage && !document.body.dataset.busy, null, { timeout: 60000 });

/** A page of its own browser storage, at rest after its first fit; `errors` collects what it logs. */
export async function openPage(browser, url, errors) {
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, acceptDownloads: true });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  await page.goto(url);
  await page.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–", null, { timeout: 60000 });
  await idle(page);
  return page;
}

/** Open a CSV of spectra with Open spectra…. */
export async function openSpectra(page, path, name) {
  await page.setInputFiles("#spectra-open", path);
  await page.waitForFunction((file) => document.getElementById("file-status").textContent.includes(`Opened ${file}`), name.replace(/\.csv$/, ""), { timeout: 30000 });
  await idle(page);
}

/** Apply the split the card shows; `blind`: keep its test set hidden. */
export async function applySplitCard(page, { blind }) {
  await page.waitForFunction(() => !document.getElementById("split-apply").hidden, null, { timeout: 30000 });
  if (!blind) await page.uncheck("#split-blind");
  // (Asked only once test results, or an earlier split, may have been seen.)
  if (await page.isVisible("#split-confirm")) await page.check("#split-confirm");
  await page.click("#split-apply");
  await page.waitForFunction(() => globalThis.patworksPage.split().split, null, { timeout: 30000 });
  await idle(page);
}

/** One checksum over a set's records (index.json: the files with their commits and SHA-256, and the studies), whatever their order. */
export const setDigest = ({ files, studies }) => createHash("sha256").update(JSON.stringify([files.map((f) => JSON.stringify(f)).sort(), Object.entries(studies).sort()])).digest("hex");

/** Press Save analysis: the text of the file offered. */
export async function saveAnalysis(page) {
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#analysis-save")]);
  return readFile(await download.path(), "utf8");
}
