// Working the page for the frozen saved analyses, shared by the script that
// writes them (make_saved_analyses.mjs) and the check that opens them
// (check_saved_analyses.mjs).

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

/** Wait until nothing is being computed. */
export const idle = (page) => page.waitForFunction(() => globalThis.patworksPage && !document.body.dataset.busy, null, { timeout: 60000 });

/** A page of its own browser storage, at rest after its first fit, with nothing left to load; `errors` collects what it logs. */
export async function openPage(browser, url, errors) {
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, acceptDownloads: true });
  const page = await context.newPage();
  // Printed as they happen too, so that the output shows during which check; with every load of a file that failed or was
  // broken off, and the navigations, which break off what a page is still loading.
  const note = (text) => console.log(`note ${new Date().toISOString().slice(11, 23)} ${page.url()}: ${text}`);
  const failed = (text) => (errors.push(text), note(text));
  page.on("pageerror", (error) => failed(error.message));
  page.on("console", (message) => message.type() === "error" && failed(message.text()));
  page.on("requestfailed", (request) => note(`${request.url()} did not load (${request.resourceType()}): ${request.failure()?.errorText}`));
  page.on("framenavigated", (frame) => frame === page.mainFrame() && note("navigated"));
  await page.goto(url);
  await page.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–", null, { timeout: 60000 });
  await idle(page);
  // The first result is computed on the page, while its worker and the Sample diagnostics still load. A caller that leaves the
  // page then breaks those loads off, and WebKit reports each as an error of the page ("due to access control checks").
  await page.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
  await page.waitForLoadState("networkidle");
  return page;
}

/** What the columns of the made-up files are, where the page asks. */
const COLUMNS = { "made-up-columns.csv": { "made-up content (%)": "reference", "made-up other (%)": "other", run: "batches", lot: "out", "Temperature (°C)": "sample", Time: "sample" } };

/** Open a CSV of spectra with Open spectra… (its gaps, if it has any, filled as the page asks, and its columns those of COLUMNS). */
export async function openSpectra(page, path, name) {
  await page.setInputFiles("#spectra-open", path);
  await page.waitForFunction((file) => document.querySelector("#ask[open], #columns-dialog[open]") || document.getElementById("file-status").textContent.includes(`Opened ${file}`), name.replace(/\.csv$/, ""), { timeout: 30000 });
  if (await page.isVisible("#columns-dialog[open]")) await chooseColumns(page, COLUMNS[name]);
  if (await page.isVisible("#ask[open] #ask-yes")) await page.click("#ask-yes");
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

/** Answer "What are these columns?": `uses`: { header: "reference", "batches", "classes", "sample", "other" or "out" }, the others as proposed; null: Cancel. */
export async function chooseColumns(page, uses = {}) {
  await page.waitForSelector("#columns-dialog[open]", { timeout: 30000 });
  if (uses === null) return page.click("#columns-cancel");
  for (const [header, use] of Object.entries(uses)) await page.selectOption(`#columns-dialog select[data-column=${JSON.stringify(header)}]`, use);
  await page.click("#columns-open");
}

/** One checksum over a set's records (index.json: the files with their commits and SHA-256, and the studies), whatever their order. */
export const setDigest = ({ files, studies }) => createHash("sha256").update(JSON.stringify([files.map((f) => JSON.stringify(f)).sort(), Object.entries(studies).sort()])).digest("hex");

/** Press Save analysis: the text of the file offered. */
export async function saveAnalysis(page) {
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#analysis-save")]);
  return readFile(await download.path(), "utf8");
}

/** The blind-mode log replaced by the summary the page makes of it (offered when storage is full, which it need not be here). */
export const summarise = async (page) => {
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
