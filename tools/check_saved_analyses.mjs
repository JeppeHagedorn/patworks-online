#!/usr/bin/env node
// Old files always open: every frozen saved analysis (tools/fixtures/saved/,
// written by the pages of earlier commits, see make_saved_analyses.mjs) is
// opened in today's page, in a browser of its own, and
//   - the page says that every saved prediction matches;
//   - what the page then saves again holds the numbers of the file, each
//     within 1e-9 (relative above 1), its settings, exclusions and split
//     (but for the time it was applied here), the version and what it
//     requires;
//   - a file saved blind stays blind: no test result on screen or in the
//     file saved again; one saved with test results shown shows them.
// The files are checked against the SHA-256 recorded when they were written,
// so none can be edited to pass, and the whole set against SET below, so none
// can go, or be written again, together with its record. Every feature the page can write in
// `requires` must be among them, blind and not blind: a new feature needs
// its files.
//
// A correction of the engine can change a file's numbers on purpose. Such a
// file is marked `changed` in index.json with the name of the correction, and
// CHANGED below holds the numbers it must have afterwards. From the commit
// that makes the correction on, the page must say that the file differs
// and why (`why`), keep its settings, and give those numbers; until then the
// file matches like any other. No other file is told a reason.
//
//   NODE_PATH=$(npm root -g) node tools/check_saved_analyses.mjs [--browser=webkit] [name ...]
//
// With names (parts of file names), only those are opened.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser, root, servePage, web } from "./page_browser.mjs";
import { applySplitCard, idle, openPage, openSpectra, saveAnalysis, setDigest } from "./saved_analyses.mjs";

const dir = join(root, "tools/fixtures/saved");
// The set as it stands. It only grows: change this only after adding files
// (make_saved_analyses.mjs prints the new line), never to a smaller number.
const SET = { files: 68, digest: "f49ca91e1e28196ce502397c7acb482ceeffe9b5458cde47c83fa2e47f99f11d" };
// The numbers that a correction changes on purpose, after it; `made`: this engine has the correction.
const CHANGED = {
  // The last point after a linear baseline is exactly 0, so Autoscale no longer makes its rounding noise a predictor (was 1.1113411103 and 1.2217677910).
  "linear-autoscale": { made: true, rmsecv: 1.1051564120, rmsep: 1.2146127098, why: "Older versions left rounding noise at the last point after a linear baseline, and Autoscale made it a predictor. It is now exactly 0." },
  // The last point after a rubber band is exactly 0 too, so what scales no longer makes a predictor of its noise (was 0.6692872024 and 0.2867673827, 4.3733831460 and 0.2829855757). The engine of before gives these numbers without that point.
  "rubberband-scaled": { made: true, rmsecv: 1.1578834336, rmsep: 0.2907484663, why: "Older versions left rounding noise at the last point after a rubber band, and scaling made it a predictor. It is now exactly 0." },
  "rubberband-autoscale": { made: true, rmsecv: 4.3733818792, rmsep: 0.2857181849, why: "Older versions left rounding noise at the last point after a rubber band, and scaling made it a predictor. It is now exactly 0." },
};
const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
const only = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));

let failures = 0;
const check = (what, actual, wanted) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: got ${JSON.stringify(actual)}, want ${JSON.stringify(wanted)}`}`);
};

// ---------------------------------------------------------------- the set itself
const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const recorded = [...Object.entries(index.studies), ...index.files.map((f) => [f.file, f.sha256])];
check(`the ${recorded.length} files are the ones recorded, unchanged since they were written`, recorded.filter(([file, sum]) => sha256(join(dir, file)) !== sum).map(([file]) => file), []);
check("the set is whole: no file has gone or been written again with its record (after adding files, change SET)", { files: index.files.length, digest: setDigest(index) }, SET);
check("no file lacks a record", readdirSync(dir).filter((file) => file !== "index.json" && !recorded.some(([name]) => name === file)), []);
check("every file names the commit whose page wrote it", index.files.filter((f) => !/^[0-9a-f]{40}$/.test(f.writtenBy)).map((f) => f.file), []);
const features = JSON.parse(readFileSync(join(web, "app.js"), "utf8").match(/const KNOWN_FEATURES = new Set\((\[[^\]]*\])\)/)[1]);
const kinds = [...[1, 2, 3].map((v) => [`version ${v}`, (f) => f.version === v]), ...features.map((name) => [`version 4 with ${name}`, (f) => f.version === 4 && f.requires.includes(name)])];
check(
  `versions 1 to 3 and each feature of version 4 (${features.join(", ")}) are here, blind and not blind`,
  kinds.flatMap(([kind, is]) => ["blind", "shown"].filter((testSet) => !index.files.some((f) => is(f) && f.testSet === testSet)).map((testSet) => `${kind}, ${testSet}`)),
  [],
);
check(
  "each correction that changes numbers has a file, blind and not blind, and each file marked so has its numbers here",
  [...Object.keys(CHANGED).flatMap((name) => ["blind", "shown"].filter((testSet) => !index.files.some((f) => f.changed === name && f.testSet === testSet)).map((testSet) => `${name}, ${testSet}`)), ...index.files.filter((f) => f.changed && !CHANGED[f.changed]).map((f) => f.file)],
  [],
);

// ---------------------------------------------------------------- each one opened
/** The paths of the values of `was` that `now` does not repeat (numbers within 1e-9, relative above 1); what `now` has besides is not looked at. */
function differences(was, now, path = "") {
  if (typeof was === "number" && typeof now === "number") return Math.abs(was - now) <= 1e-9 * Math.max(1, Math.abs(was)) ? [] : [`${path}: ${was} is now ${now}`];
  if (Array.isArray(was)) return Array.isArray(now) && was.length === now.length ? was.flatMap((v, i) => differences(v, now[i], `${path}[${i}]`)) : [`${path}: another length`];
  if (was && typeof was === "object") return now && typeof now === "object" ? Object.keys(was).flatMap((key) => differences(was[key], now[key], path ? `${path}.${key}` : key)) : [`${path}: gone`];
  return was === now ? [] : [`${path}: ${JSON.stringify(was)} is now ${JSON.stringify(now)}`];
}
const count = (value) => (Array.isArray(value) ? value.reduce((n, v) => n + count(v), 0) : value && typeof value === "object" ? count(Object.values(value)) : typeof value === "number" ? 1 : 0);
/** The test results a file holds (their names). */
const outcomes = (saved) => [
  ...["rmsep", "biasTest", "r2Test", "testAccuracy", "testBalancedAccuracy", "testMcc"].filter((key) => Object.hasOwn(saved.results, key)),
  ...(saved.results.statistics?.test ? ["statistics.test"] : []),
];

const { origin, close } = await servePage();
const browser = await launchBrowser();
const errors = [];
let opened = 0;
for (const { file, study, testSet, changed } of index.files) {
  if (only.length && !only.some((name) => file.includes(name))) continue;
  opened++;
  const corrected = CHANGED[changed]?.made ? CHANGED[changed] : null;
  const path = join(dir, file);
  const saved = JSON.parse(readFileSync(path, "utf8"));
  const page = await openPage(browser, origin, errors);
  try {
    if (study !== "beer") await openSpectra(page, join(dir, study), study);
    const open = async () => {
      await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
      await page.setInputFiles("#analysis-open", path);
      await page.waitForFunction(() => document.getElementById("file-status").textContent !== "", null, { timeout: 60000 });
      await idle(page);
      return page.textContent("#file-status");
    };
    let status = await open();
    if (saved.split) {
      // A split is a study of its own: the page offers it, and the file opens once it is applied.
      check(`${file}: the page offers the file's split first`, /now offers that split/.test(status), true);
      await page.waitForFunction(() => document.getElementById("split-replace") && globalThis.patworksPage.split().card?.proposal, null, { timeout: 30000 });
      if (await page.isVisible("#split-replace")) await page.check("#split-replace");
      await applySplitCard(page, { blind: testSet !== "shown" });
      status = await open();
    }
    const [, predictions] = status.match(/: all (\d+) saved (?:class )?predictions match/) ?? [];
    if (corrected) check(`${file}: opens, and the page says that the predictions differ`, /: the predictions differ from the saved ones by up to \d/.test(status) ? [] : status, []);
    if (corrected) check(`${file}: ... and why`, status.includes(` ${corrected.why} Saved with build ${saved.app.build}; `) ? [] : status, []);
    else if (/Older versions|This version treats/.test(status)) check(`${file}: is told no reason for a difference`, status, "");
    if (!corrected) check(`${file}: opens, and the page finds every saved prediction again (${predictions ?? "none"})`, predictions ? [] : status, []);
    const again = JSON.parse(await saveAnalysis(page));
    // (When a split was applied is a fact about this browser, not about the split.)
    if (saved.split) again.split.appliedAt = saved.split.appliedAt;
    const parts = ["settings", "split", "batches", "gaps", "read", "results", "study"].filter((part) => !(corrected && part === "results"));
    const same = parts.flatMap((part) => (saved[part] === undefined ? [] : differences(saved[part], again[part], part)));
    check(`${file}: saved again, it has the same settings${corrected ? "" : ` and results (${count(saved.results)} numbers)`}`, same.slice(0, 5), []);
    // (The names of its results too: a blind one gains no test result.)
    if (corrected) check(`${file}: saved again, it has the corrected numbers`, [Object.keys(again.results).sort(), differences({ rmsecv: corrected.rmsecv, ...(testSet === "blind" ? {} : { rmsep: corrected.rmsep }) }, again.results)], [Object.keys(saved.results).sort(), []]);
    // A study with batches says how its design treats them. A file from before could not: it keeps its folds by row and every row equal, labelled.
    const older = Boolean(again.batches) && !saved.batches;
    if (older) check(`${file}: from before batches: its design by row, labelled where it splits batches`, [again.batches.whole, again.batches.unit, again.batches.reason, /batches split across folds/.test(await page.textContent("#tile-rmsecv-note"))], [false, "row", "opened from a file saved before the page checked batches", true]);
    check(`${file}: saved again, it is of the same version and requires the same${older ? ", and batches" : ""}`, [again.version, again.requires ?? []], older ? [4, [...(saved.requires ?? []), "batches"]] : [saved.version, saved.requires ?? []]);
    // The test results: hidden on screen and left out, or shown.
    const tile = await page.innerText(saved.settings.model === "plsda" ? "#ctile-test-ba" : "#tile-rmsep");
    if (testSet === "blind") check(`${file}: its test set stays blind`, [saved.blind.blind, saved.blind.revealed, again.blind.blind, again.blind.revealed, outcomes(again), tile], [true, false, true, false, [], "hidden"]);
    else check(`${file}: its test results are shown`, [again.blind.blind, again.blind.revealed, outcomes(again).length > 0, tile !== "hidden" && tile !== "–"], [testSet !== "shown", testSet !== "shown", true, true]);
  } catch (error) {
    check(`${file}: could not be opened`, error.message, "");
  }
  await page.context().close();
}
check("something was opened", opened > 0, true);
check("no page logged an error", errors, []);
await browser.close();
close();
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log(`Saved analyses: ${opened} files of earlier pages open and give their numbers again.`);
