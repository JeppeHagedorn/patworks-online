#!/usr/bin/env node
// Files and spectra that the page once refused without a reason, or opened
// without saying enough, in a browser:
//   - a saved analysis of a format later than this page reads: how to open it;
//   - a file whose test set is hidden while it is read with other columns
//     (a record under its key with "~read-…", written here as the page keeps
//     one): it opens hidden, its log says so, a lock shows its own results
//     only, and the Monitoring view hides its references;
//   - numbers that a correction of the engine changed: the reason, in the page
//     and in the Monitoring view (there without an alarm), for the chains and
//     the files it is true of, and no others;
//   - T² and Q limits that a model does not have: which, and why;
//   - spectra with gaps: the question, what is filled, what is refused, and
//     that every route that fits the model on screen gets the same spectra
//     (complete, or with their gaps when its first step fills them itself);
//   - the texts of all this where they stand: they fit the window, name the
//     stage they send to, and a result moves nothing with them.
//
//   NODE_PATH=$(npm root -g) node tools/check_gaps_page.mjs [--browser=webkit] [--view=stages] [--only=<words of a section>]
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { beforeCorrection, changedNumbers, correctedSince, gapWords, gapsOfParts, onlyInTest, spectraGaps, undefinedLimits } from "../web/analysis.js";
import * as pw from "../web/patworks.js";
import { launchBrowser, servePage } from "./page_browser.mjs";
import { synthetic } from "./page_fixtures.mjs";
import { inStages, onScreen } from "./page_stages.mjs";
import { movedByResults } from "./presses.mjs";
import { applySplitCard, idle } from "./saved_analyses.mjs";
import { STAGES } from "../web/stages.js";

const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice(7) ?? "";
let failures = 0;
const check = (what, actual, wanted = true) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `\n       got ${JSON.stringify(actual)}\n    wanted ${JSON.stringify(wanted)}`}`);
};

const { origin, close } = await servePage();
// The page before the correction that changes numbers: what it saves is opened in this one.
const earlier = await servePage({ commit: "fdab075fa23f3e4c66b29037165ac0a552cc0ebc" });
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

// ---------------------------------------------------------------- why a number differs
const NOISE = "Older versions left rounding noise at the last point after a linear baseline, and Autoscale made it a predictor. It is now exactly 0.";
const CONSTANT = "This version treats constant channels in another way, as PATworks 1.2.0; that can be the reason.";
const HULL = "Older versions left rounding noise at the last point after a rubber band, and scaling made it a predictor. It is now exactly 0.";
const HULL_CAN = "Older versions could leave rounding noise at the last point after a rubber band, and scaling made it a predictor; that can be the reason.";
const SINCE_HULL = "Since then a rounding fault after a rubber band was corrected, so its test result can differ from the one you saw.";
const SINCE = "Since then a rounding fault after a linear baseline was corrected, so its test result can differ from the one you saw.";

section("reasons, without a page", async () => {
  // Both engines, the last before the correction and the first after it, fitted each of these 990 chains on beer, with PLS and with PCR of 5
  // components: the predictions of six differ by more than 1e-9 (by 0.02 to 0.17). The seventh, with range(minmax), does where the spectra
  // lie above their baseline, so that the 0 of the ends is their minimum (see "files of the page before").
  const chains = [];
  for (const b of ["", "linear", "detrend(1)", "rubberband", "asls(1e5,0.01)"]) {
    for (const s of ["", "snv", "msc", "emsc(2)", "rnv(25)", "band(1100,1300)", "peak(1200)", "vector(1)", "vector(2)", "range(minmax)", "range(max)"]) {
      for (const f of ["", "sg(15,2,0)", "sg(15,2,1)", "nw(5,5,1)", "mean(5)", "whittaker(1e2)"]) for (const c of ["", "pareto", "autoscale"]) chains.push([b, s, f, c].filter(Boolean).join(">") || "none");
    }
  }
  const seven = ["", "band(1100,1300)", "peak(1200)", "vector(1)", "vector(2)", "range(minmax)", "range(max)"].map((s) => ["linear", s, "autoscale"].filter(Boolean).join(">"));
  check("the chains of the controls that the correction changes, and no others", chains.filter((token) => changedNumbers(token) !== ""), seven);
  check("... also after a spike filter", changedNumbers("hampel(7,3)>linear>autoscale"), NOISE);
  check("... and with a smoothing that changes nothing (order 4 in a window of 5), in words that hold there: no other smoothing, and only where the baseline's 0 reaches Autoscale", ["linear>sg(5,4,0)>autoscale", "linear>vector(1)>sg(5,4,0)>autoscale", "linear>sg(7,4,0)>autoscale", "linear>snv>sg(5,4,0)>autoscale", "linear>sg(5,4,0)", "sg(5,4,0)>autoscale"].map((token) => changedNumbers(token)), [CONSTANT, CONSTANT, "", "", "", ""]);
  const pls = { op: "pls1", components: 3, scale: false };
  const scaler = { op: "StandardScaler", WithMean: true, WithStd: true };
  const mirrored = { op: "SavGol", Window: 15, PolyOrder: 2, Derivative: 1, PaddingMode: "mirror" };
  for (const [what, steps, wanted] of [
    ["a linear baseline, a vector norm, a scaler", [{ op: "LinearBaseline" }, { op: "VectorNormalizer", LNorm: 2 }, scaler, pls], NOISE],
    ["a linear baseline, a min-max normalisation, a scaler", [{ op: "LinearBaseline" }, { op: "RangeNormalizer", UseMin: true }, scaler, pls], NOISE],
    ["a linear baseline, SNV, a scaler", [{ op: "LinearBaseline" }, { op: "snv" }, scaler, pls], CONSTANT],
    ["a linear baseline and a scaled model", [{ op: "LinearBaseline" }, { ...pls, scale: true }], CONSTANT],
    ["a mirrored first derivative and a scaler", [mirrored, scaler, pls], CONSTANT],
    // (As a script writes its options: 0.009 to 0.011 apart on beer. Without Derivative it is the first of Norris and Williams, and none of Savitzky and Golay.)
    ["the same in small letters", [{ op: "SavGol", window: 7, polyOrder: 2, derivative: 1, paddingMode: "mirror" }, scaler, pls], CONSTANT],
    ["a mirrored Norris-Williams derivative as it comes", [{ op: "NorrisWilliamsDerivative", paddingMode: "mirror" }, scaler, pls], CONSTANT],
    ["a mirrored smoothing", [{ op: "SavGol", window: 7, polyOrder: 2, paddingMode: "mirror" }, scaler, pls], ""],
    ["a mirrored second derivative and a scaler", [{ ...mirrored, Derivative: 2 }, scaler, pls], ""],
    ["a first derivative as the page makes it, and a scaler", [{ ...mirrored, PaddingMode: "nearest" }, scaler, pls], ""],
    ["a mirrored derivative without a scaler", [mirrored, pls], ""],
    ["... or with one that only centres", [mirrored, { ...scaler, WithStd: false }, pls], ""],
    ["SNIP baseline and a scaler", [{ op: "SNIPBaseline" }, scaler, pls], CONSTANT],
    ["scaled k-NN", [{ op: "knnRegression", neighbors: 3, scale: true }], CONSTANT],
    // (With the engines around the first correction these gave numbers 0.02 to 0.25 apart.)
    ["a linear baseline and MLR that scales", [{ op: "LinearBaseline" }, { op: "mlr", scale: true }], CONSTANT],
    ["a linear baseline and Huber PLS that scales", [{ op: "LinearBaseline" }, { op: "HuberPLS", components: 3, scale: true }], CONSTANT],
    ["a linear baseline and VastScaler by its largest values", [{ op: "LinearBaseline" }, { op: "VastScaler", scaling: "maxabs" }, pls], CONSTANT],
    ["a linear baseline and FeatureModeScaler", [{ op: "LinearBaseline" }, { op: "FeatureModeScaler", scaling: "sample-std" }, pls], CONSTANT],
    ["k-NN that does not scale", [{ op: "knnRegression", neighbors: 3, scale: false }], ""],
    ["LS-SVM as it comes", [{ op: "snv" }, { op: "LSSVM", scale: true }], CONSTANT],
    ["SNV and PLS", [{ op: "snv" }, pls], ""],
  ]) check(`a recipe with ${what}`, changedNumbers("recipe", steps), wanted);
  check(
    "before the correction: by the time, by the build of an offline copy, and never when a file does not say",
    [["2026-12-24T08:33:50.887Z", "41c1ac688f38"], ["2026-12-24T13:57:33Z"], ["2026-12-24T13:57:34Z"], ["2026-12-25T10:00:00Z", "cb7d3c99f29d"], ["2026-12-25T10:00:00Z", "d6a39539c17b"], [undefined], ["soon", null]].map(([at, build]) => beforeCorrection(at, build)),
    [true, true, false, true, false, false, false],
  );
  // The second correction: a rubber band. The engines before and after it (e8d7214 and this one) gave other predictions of beer for the steps that have HULL here, by 0.004 to 1, and for the others the same to 1e-9.
  const band = { op: "RubberbandBaseline" };
  const linearSVM = { op: "LSSVM", kernel: "linear", scale: true };
  for (const [what, steps, wanted] of [
    ["SNV, a rubber band, a scaler", [{ op: "snv" }, band, scaler, pls], HULL],
    ["MSC, a rubber band, LS-SVM", [{ op: "MSC" }, band, linearSVM], HULL],
    ["SNV, a rubber band, scaled PCR", [{ op: "snv" }, band, { op: "pcr", components: 3, scale: true }], HULL],
    ["SNV, a rubber band, scaled Huber PLS", [{ op: "snv" }, band, { op: "HuberPLS", components: 3, scale: true }], HULL],
    ["SNV, a rubber band, a window, a scaler that centres, scaled PCR", [{ op: "snv" }, band, { op: "RangeSelector" }, { ...scaler, WithStd: false }, { op: "pcr", components: 3, scale: true }], HULL],
    ["a rubber band and a scaler", [band, scaler, pls], HULL_CAN],
    ["SNV, a rubber band, a linear baseline, a scaler", [{ op: "snv" }, band, { op: "LinearBaseline" }, scaler, pls], HULL_CAN],
    // (With each of the next ones that has words here the engines gave other numbers too, from 0.004 up; the same where the ends are at one level again before the rubber band, where only a possible cause is named.)
    ["SNV, a rubber band, MLR that scales", [{ op: "snv" }, band, { op: "mlr", fitIntercept: true, scale: true }], HULL],
    ["SNV, a rubber band, MLR", [{ op: "snv" }, band, { op: "mlr", fitIntercept: true, scale: false }], ""],
    ...["MeanCenter", "ParetoScaler", "MinMaxScaler", "VastScaler", "PoissonScaler", "BlockScaler", "MedianFilter", "HampelFilter", "PQN", "ReferenceBaseline", "FittedImputer"].map((op) => [`SNV, a rubber band, ${op}, LS-SVM`, [{ op: "snv" }, band, { op }, linearSVM], HULL]),
    ...["OSC", "OPLSFilter", "DirectOrthogonalization", "GLSW", "GroupCenter", "MCUVESelector", "SplineBaseline"].map((op) => [`SNV, a rubber band, ${op}, a scaler`, [{ op: "snv" }, band, { op }, scaler, pls], HULL_CAN]),
    ["SNV, a rubber band, a smoothing over the samples, a scaler", [{ op: "snv" }, band, { op: "SavGol", Window: 5, PolyOrder: 2, Derivative: 0, Dimension: 1 }, scaler, pls], HULL_CAN],
    ...["sample-std", "range", "maxabs", "rms", "level"].map((scaling) => [`SNV, a rubber band, VastScaler by ${scaling}`, [{ op: "snv" }, band, { op: "VastScaler", scaling }, pls], HULL]),
    ...["sample-std", "rms"].map((Scaling) => [`SNV, a rubber band, FeatureModeScaler by ${Scaling}`, [{ op: "snv" }, band, { op: "FeatureModeScaler", Scaling }, pls], HULL]),
    ["SNV, a rubber band, the pooled scale of groups", [{ op: "snv" }, band, { op: "GroupCenter", mode: "within", pooledScale: true }, pls], HULL],
    ["a union with SNV, a rubber band and a scaler in a branch", [{ op: "FeatureUnion", branches: [{ name: "a", steps: [{ op: "snv" }, band, scaler] }, { name: "b", steps: "passthrough" }] }, pls], HULL_CAN],
    ["... with the scaling after it", [{ op: "FeatureUnion", branches: [{ name: "a", steps: [{ op: "snv" }, band] }, { name: "b", steps: "passthrough" }] }, linearSVM], HULL_CAN],
    ["... without any", [{ op: "FeatureUnion", branches: [{ name: "a", steps: [{ op: "snv" }, band] }, { name: "b", steps: "passthrough" }] }, pls], ""],
    ["SPORT with them in a view", [{ op: "SPORT", views: [[{ op: "snv" }, band, scaler], []], components: [2, 1] }], HULL_CAN],
    ...["LinearBaseline", "AsLS", "SplineBaseline"].map((op) => [`SNV, ${op}, a rubber band, a scaler: the ends are at one level again`, [{ op: "snv" }, { op }, band, scaler, pls], HULL_CAN]),
    ["SNV, a rubber band, a window that can leave the last point out, a scaler", [{ op: "snv" }, band, { op: "RangeSelector", Start: 1200, End: 1500 }, scaler, pls], HULL_CAN],
    // (A smoothing leaves the ends as far apart as they are: the engines gave numbers 0.002 to 1 apart, of beer and of made-up spectra. A derivative does not.)
    ...["SavGol", "MeanFilter", "MedianFilter", "GaussianSmoother", "WhittakerFilter", "LOWESSSmoother", "PSplineSmoother", "ModifiedSincFilter", "WaveletDenoiser"].map((op) => [`SNV, ${op}, a rubber band, a scaler`, [{ op: "snv" }, { op }, band, scaler, pls], HULL]),
    ["SNV, a first derivative, a rubber band, a scaler", [{ op: "snv" }, { op: "SavGol", window: 15, polyOrder: 2, derivative: 1 }, band, scaler, pls], HULL_CAN],
    ["SNV, a Norris-Williams derivative, a rubber band, a scaler", [{ op: "snv" }, { op: "NorrisWilliamsDerivative" }, band, scaler, pls], HULL_CAN],
    ["SNV, a smoothing over the samples, a rubber band, a scaler", [{ op: "snv" }, { op: "MeanFilter", dimension: 1 }, band, scaler, pls], HULL_CAN],
    ["SNV, a rubber band, a band normalisation of its own band, LS-SVM", [{ op: "snv" }, band, { op: "BandNormalizer", start: 1200, end: 1300 }, linearSVM], HULL],
    // (With some spectra these two leave the noise.)
    ...["TopHatBaseline", "LOWESSSmoother"].map((op) => [`SNV, a rubber band, ${op}, LS-SVM`, [{ op: "snv" }, band, { op }, linearSVM], HULL_CAN]),
    ["SNV, a rubber band, a k-NN that does not scale", [{ op: "snv" }, band, { op: "knnRegression", neighbors: 3, scale: false }], ""],
    ["SNV, a rubber band, SNV, a scaler", [{ op: "snv" }, band, { op: "snv" }, scaler, pls], ""],
    ["SNV, a rubber band, a smoothing, a scaler", [{ op: "snv" }, band, { op: "SavGol", Window: 15, PolyOrder: 2, Derivative: 0, PaddingMode: "nearest" }, scaler, pls], ""],
    ["SNV, a rubber band, Pareto", [{ op: "snv" }, band, { op: "ParetoScaler" }, pls], ""],
    ["SNV, a rubber band, PLS that scales", [{ op: "snv" }, band, { ...pls, scale: true }], ""],
    ["SNV, a rubber band, PLS", [{ op: "snv" }, band, pls], ""],
    ["SNV and LS-SVM", [{ op: "snv" }, linearSVM], ""],
  ]) check(`a recipe with ${what}, by the rubber band`, changedNumbers("recipe", steps, 1), wanted);
  check("the chains of the controls that the rubber band can concern, whose first step it is", chains.filter((token) => changedNumbers(token, null, 1) !== "").sort(), ["", "band(1100,1300)", "peak(1200)", "vector(1)", "vector(2)", "range(minmax)", "range(max)"].map((s) => ["rubberband", s, "autoscale"].filter(Boolean).join(">")).sort());
  check("before the second correction: by the time, by the build of an offline copy, those of the first too", [["2026-12-28T09:00:00Z", "84d23a7ec230"], ["2027-01-05T09:00:00Z", "84d23a7ec230"], ["2027-01-05T09:00:00Z", "cb7d3c99f29d"], ["2027-01-05T09:00:00Z", "0123456789ab"], [undefined]].map(([at, build]) => beforeCorrection(at, build, 1)), [true, true, true, false, false]);
  check("... by each engine that was published between the two corrections", ["d6a39539c17b", "8d5a86fdf2c3", "42ce60f23ff0", "598599ecefb1", "253e5b72891c", "6b242d96de59", "84d23a7ec230"].filter((build) => !beforeCorrection("2027-01-05T09:00:00Z", build, 1)), []);
  const two = { recipe: { steps: [{ op: "LinearBaseline" }, scaler, { op: "snv" }, band], model: linearSVM }, preprocess: "recipe" };
  check("a model that both corrections concern is told both", [correctedSince({ at: "2026-12-20T00:00:00Z", ...two }), correctedSince({ at: "2026-12-27T00:00:00Z", ...two }), correctedSince({ at: "2027-01-05T00:00:00Z", ...two })], [{ reason: `${NOISE} ${HULL}`, after: ["a linear baseline", "a rubber band"] }, { reason: HULL, after: ["a rubber band"] }, { reason: "", after: [] }]);
  check("a study locked with a smoothing before the rubber band is told that its result can differ", correctedSince({ at: "2026-12-27T00:00:00Z", preprocess: "recipe", recipe: { steps: [{ op: "snv" }, { op: "WhittakerFilter" }, band], model: linearSVM } }).after, ["a rubber band"]);
  const of = { rows: 4, components: 3 };
  check("which limits a model does not have", [
    undefinedLimits({ t2: 1, t2Calibration: 1, q: 1 }, { ...of, own: true }),
    undefinedLimits({ t2: 1, t2Calibration: NaN, q: NaN }, { ...of, own: true }),
    undefinedLimits({ t2: 1, t2Calibration: NaN, q: 1 }, of),
    undefinedLimits({ t2: NaN, t2Calibration: NaN, q: 1 }, { rows: 1, components: 1, own: true }),
  ], [[], ["No T² limit for the calibration: 4 calibration rows are too few for 3 components.", "No Q limit: this model leaves no residual variation."], [], ["No T² limit: 1 calibration rows are too few for 1 component."]]);
});

const frozen = (name) => JSON.parse(readFileSync(new URL(`fixtures/saved/${name}.json`, import.meta.url), "utf8"));
const later = (saved) => ({ ...saved, savedAt: "2026-12-26T10:00:00.000Z", app: { ...saved.app, build: "0123456789ab" } });
/** The same file with every saved prediction off by a little. */
const off = (saved) => ({ ...saved, results: { ...saved.results, outOfFoldPredictions: saved.results.outOfFoldPredictions.map((v) => v + 0.01) } });
/** A recipe from before with a model that scales, whose saved predictions are those without scaling: they differ. */
const scaledRecipe = (() => {
  const saved = frozen("v4-steps-recipe");
  saved.settings.model = "pcr";
  saved.settings.recipe.model = { op: "pcr", version: 1, components: saved.settings.recipe.model.components, fitIntercept: true, scale: true };
  return saved;
})();
const old = frozen("v4-linear-wave10");
const oldBlind = frozen("v4-linear-wave10-blind");

section("numbers that differ, in the page", async () => {
  const context = await newContext();
  const page = await go(context);
  const snv = await save(page);
  const early = { ...snv, savedAt: old.savedAt, app: old.app };
  const said = async (saved, name) => {
    const status = await openAnalysis(page, saved, name);
    return [/ the predictions differ from the saved ones by up to \d/.test(status), status.includes(NOISE), status.includes(CONSTANT)];
  };
  check("a file from before the correction, with a chain it changes: the page says why", await said(old, "old.json"), [true, true, false]);
  check("... the same from an offline copy of the version before, saved later", await said({ ...later(old), app: old.app }, "copy.json"), [true, true, false]);
  check("... the same made after it: no reason is made up", await said(later(old), "later.json"), [true, false, false]);
  check("another chain, from before: no reason is made up", await said(off(early), "snv.json"), [true, false, false]);
  check("a recipe with a model that scales, from before: it can be the reason", await said(scaledRecipe, "recipe.json"), [true, false, true]);
  const now = await openAnalysis(page, early, "same.json");
  check("a file that matches says nothing of it", [/ saved predictions match/.test(now), now.includes(NOISE)], [true, false]);
  await context.close();

  const blind = await go(await newContext());
  const status = await openAnalysis(blind, oldBlind, "blind.json");
  check("blind: the reason, and no test result", [status.includes(NOISE), (await blindness(blind)).hidden, (await blindness(blind)).tile], [true, true, false]);
  await blind.context().close();
});

/** 24 calibration and 8 test spectra with bands above a falling baseline, as absorbance and Raman spectra are; made up, with rounding of their own. */
const peaks = (() => {
  let s = 12345;
  const random = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const axis = Array.from({ length: 80 }, (_, j) => 1000 + 10 * j);
  const rows = Array.from({ length: 32 }, (_, i) => {
    const [y, other, offset, slope] = [5 + 10 * random(), random(), 1.1 + 0.3 * random(), 0.05 * random() - 1];
    const band = (t, centre, width) => Math.exp(-0.5 * ((t - centre) / width) ** 2);
    const values = axis.map((_, j) => ((t) => offset + slope * t + 0.05 * y * band(t, 0.5, 0.08) + 0.3 * other * band(t, 0.3, 0.06) + 0.4 * band(t, 0.7, 0.05) + 0.002 * random() * Math.sin(Math.PI * t))(j / 79));
    return [`P${i + 1}`, i % 4 === 3 ? "test" : "calibration", y, ...values.map((v) => v.toFixed(5))].join(",");
  });
  return `${["id", "role", "made-up content (%)", ...axis].join(",")}\n${rows.join("\n")}\n`;
})();

section("files of the page before the correction", async () => {
  /** What the page before the correction saves with these settings, after `prepare`. */
  const savedBefore = async (query, data = null, prepare = null) => {
    const context = await newContext();
    const page = await watched(context);
    await page.goto(`${earlier.origin}/${query}`);
    await page.waitForFunction(() => globalThis.patworksPage?.engine().worker && globalThis.patworksPage.engine().drawn > 0, null, { timeout: 60000 });
    await idle(page);
    if (data) await openCsv(page, data, "peaks.csv");
    await prepare?.(page);
    const saved = await save(page);
    await context.close();
    return saved;
  };
  const context = await newContext();
  const page = await go(context);
  const said = async (saved, name) => {
    const status = await openAnalysis(page, saved, name);
    return [/: ([a-z ]*)/.exec(status)[1].trim(), / differ from the saved ones /.test(status), / saved predictions match/.test(status), status.includes(NOISE), status.includes(CONSTANT)];
  };

  // Every saved number is found again: nothing needs a reason, though the word "difference" is there.
  const scaled = pw.recipe({ study: beer, window: [1000, 1800], template: pw.pipeline(pw.snv(), pw.lssvm()), validation: { method: "venetian", folds: 5, blockSize: 1 } });
  delete scaled.study.sha256;
  const lssvm = await savedBefore("", null, (tab) => openRecipe(tab, scaled, "lssvm.json"));
  check("an LS-SVM recipe that scales, saved before", [lssvm.settings.model, lssvm.settings.recipe?.model.scale], ["LSSVM", true]);
  check("... matches, and no reason is given for a difference that is not there", await said(lssvm, "lssvm.json"), ["all", false, true, false, false]);
  const lastOut = await savedBefore(`?lv=5&pre=${encodeURIComponent("linear>autoscale")}`, null, async (tab) => {
    await openAll(tab);
    await tab.evaluate(() => { document.getElementById("range-from").value = "2248"; document.getElementById("range-to").value = "2250"; document.getElementById("exclude-range-button").click(); });
    await tab.waitForFunction(() => globalThis.patworksPage.state().excludedRanges.length === 1);
    await idle(tab);
  });
  check("a linear baseline and Autoscale without the last variable, saved before", lastOut.settings.excludedRanges, [[2248, 2250]]);
  check("... matches, and no reason is given", await said(lastOut, "last-out.json"), ["all", false, true, false, false]);

  // A smoothing that changes nothing: the last point is as good as constant, not exactly 0.
  const smoothed = await savedBefore(`?lv=5&pre=${encodeURIComponent("linear>sg(5,4,0)>autoscale")}`);
  check("a linear baseline, a smoothing that changes nothing and Autoscale: the page says what can be the reason", await said(smoothed, "smoothed.json"), ["the predictions differ from the saved ones by up to", true, false, false, true]);

  // The correction makes the lowest RMSECV choose another number of components.
  const counted = await savedBefore(`?lv=auto&from=400&to=2250&pre=${encodeURIComponent("linear>range(max)>autoscale")}`);
  const status = await openAnalysis(page, counted, "auto.json");
  check("the lowest RMSECV chooses another number of components: the page says why", status.startsWith(`Opened auto.json: the saved model had 8 LV, this one has 9 LV. ${NOISE} `) || status);
  check("... the same made after the correction: no reason is made up", (await openAnalysis(page, later(counted), "auto-later.json")).includes(NOISE), false);

  // Bands above the baseline: the min-max normalisation keeps the 0 of the ends.
  const setTwo = async (tab) => choose(tab, "lv", "2");
  const minmax = await savedBefore(`?pre=${encodeURIComponent("linear>range(minmax)>autoscale")}`, peaks, setTwo);
  await openCsv(page, peaks, "peaks.csv");
  check("a linear baseline, min-max and Autoscale, bands above the baseline: the page says why", await said(minmax, "minmax.json"), ["the predictions differ from the saved ones by up to", true, false, true, false]);
  const view = await watched(context);
  await view.goto(`${origin}/monitor.html`);
  await view.waitForFunction(() => globalThis.patworksMonitor);
  const [text, alarms] = await calibrated(view, minmax, "minmax.json", asFile(peaks, "peaks.csv"));
  check("... and the Monitoring view, without an alarm", [/differ by up to \d/.test(text), text.includes(NOISE), /another build/.test(text), alarms], [true, true, false, []]);
  await context.close();
});

section("a model locked before the correction", async () => {
  for (const [what, chain, at, wanted] of [
    ["a linear baseline and Autoscale, locked before", "linear>autoscale", "2026-12-24T09:00:00Z", true],
    ["... locked after it", "linear>autoscale", "2026-12-24T18:00:00Z", false],
    ["another chain, locked before", "linear>snv>autoscale", "2026-12-24T09:00:00Z", false],
  ]) {
    const context = await newContext();
    const page = await watched(context);
    await page.clock.setFixedTime(new Date(at));
    await page.goto(`${origin}/?blind=1&pre=${encodeURIComponent(chain)}&lv=5`);
    await page.waitForFunction(() => globalThis.patworksPage?.engine().worker && globalThis.patworksPage.engine().drawn > 0, null, { timeout: 60000 });
    await idle(page);
    await click(page, "reveal");
    check(`${what}: locked`, (await page.evaluate(() => globalThis.patworksPage.state().exposures.map((entry) => entry.how))).includes("locked"));
    await page.close();
    const again = await go(context);
    const status = await again.textContent("#file-status");
    check(`${what}: opened again, it says ${wanted ? "that its test result can differ" : "nothing of a fault"}`, [/ opened with the model locked here /.test(status), status.includes(SINCE)], [true, wanted]);
    await context.close();
  }
  // A rubber band after SNV comes with a recipe alone.
  const { settings } = frozen("v4-hull-figures");
  const method = { schema: "patworks.recipe", version: 1, steps: [...settings.recipe.steps, settings.recipe.model], input: { axisUnit: "nm", window: { from: 400, to: 2250 }, response: "original extract", responseUnit: "% Plato" }, validation: { rows: 40, method: "venetian", folds: 5, blockSize: 1, seed: 0 } };
  for (const [what, at, wanted] of [["SNV, a rubber band and LS-SVM, locked before", "2026-12-27T09:00:00Z", true], ["... locked after it", "2027-01-05T09:00:00Z", false]]) {
    const context = await newContext();
    const page = await watched(context);
    await page.clock.setFixedTime(new Date(at));
    await page.goto(`${origin}/?blind=1`);
    await page.waitForFunction(() => globalThis.patworksPage?.engine().worker && globalThis.patworksPage.engine().drawn > 0, null, { timeout: 60000 });
    await idle(page);
    await openRecipe(page, method, "hull.json");
    await click(page, "reveal");
    check(`${what}: locked`, (await page.evaluate(() => globalThis.patworksPage.state().exposures.map((entry) => entry.how))).includes("locked"));
    await page.close();
    const again = await go(context);
    const status = await again.textContent("#file-status");
    check(`${what}: opened again, it says ${wanted ? "that its test result can differ" : "nothing of a fault"}`, [/ opened with the model locked here /.test(status), status.includes(SINCE_HULL), status.includes(SINCE)], [true, wanted, false]);
    await context.close();
  }
});

/** The Monitoring view with a saved analysis as its calibration: what it says, and what of it is an alarm. */
const calibrated = async (view, saved, name, study = null) => {
  await view.selectOption("#cal-source", "analysis");
  if (study) await view.setInputFiles("#cal-files", study);
  await view.setInputFiles("#cal-analysis", { name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(saved)) });
  await view.waitForFunction((file) => document.getElementById("cal-text").textContent.includes(file), name, { timeout: 60000 });
  return view.evaluate(() => [document.getElementById("cal-text").textContent, [...document.querySelectorAll("#cal-text .alarm")].map((el) => el.textContent)]);
};

section("numbers that differ, in the Monitoring view", async () => {
  const context = await newContext();
  const view = await watched(context);
  await view.goto(`${origin}/monitor.html`);
  await view.waitForFunction(() => globalThis.patworksMonitor);
  const OTHER = "(another build, or settings this view cannot represent)";
  const says = ([text, alarms]) => [/differ by up to \d/.test(text), text.includes(NOISE), text.includes(OTHER), alarms.length];
  check("a file from before the correction, with a chain it changes: why, and no alarm", says(await calibrated(view, old, "old.json")), [true, true, false, 0]);
  await view.click("#seq-example-drift");
  await view.waitForFunction(() => /beer|spectra/.test(document.getElementById("seq-source").textContent));
  await view.click("#chart-run");
  await view.waitForFunction(() => /does not reproduce old\.json/.test(document.getElementById("chart-text").textContent), null, { timeout: 60000 });
  check("... nor on its charts", await view.evaluate(() => [...document.querySelectorAll("#chart-text .alarm")].map((el) => el.textContent).filter((text) => /reproduce/.test(text))), []);
  const hull = await calibrated(view, frozen("v4-hull-autoscale-figures"), "hull.json");
  check("a file from before the rubber band's correction, after MSC and before a scaler: why, and no alarm", [/differ by up to \d/.test(hull[0]), hull[0].includes(HULL), hull[0].includes(OTHER), hull[1]], [true, true, false, []]);
  check("... the same made after the correction: an alarm, as before", says(await calibrated(view, later(old), "later.json")), [true, false, true, 1]);
  const recipe = await calibrated(view, scaledRecipe, "recipe.json");
  check("a recipe with a model that scales, from before: what can be the reason, and still an alarm", [recipe[0].includes(CONSTANT), ...says(recipe)], [true, true, false, false, 1]);
  const page = await go(context);
  const snv = await save(page);
  check("another chain, from before: an alarm, as before", says(await calibrated(view, off({ ...snv, savedAt: old.savedAt, app: old.app }), "snv.json")), [true, false, true, 1]);
  await context.close();
});

// ---------------------------------------------------------------- limits that a model does not have
/** Spectra made of two made-up bands and nothing else: two components leave nothing. 12 calibration rows and 4 test rows. */
const twoBands = (() => {
  const axis = Array.from({ length: 12 }, (_, k) => 1000 + 10 * k);
  const band = (centre) => axis.map((x) => Math.exp(-(((x - centre) / 25) ** 2)));
  const [a, b] = [band(1030), band(1080)];
  const rows = Array.from({ length: 16 }, (_, i) => [1 + ((i * 7) % 16) / 8, 2 + ((i * 5) % 16) / 9]);
  return `${["id", "role", "made-up content (%)", ...axis].join(",")}\n${rows.map(([u, v], i) => [`B${i + 1}`, i % 4 === 3 ? "test" : "calibration", 3 * u + v, ...axis.map((_, k) => u * a[k] + v * b[k])].join(",")).join("\n")}\n`;
})();
const NO_Q = "No Q limit: this model leaves no residual variation.";
/** Where a range is excluded, before anything is: the Curation card is not on screen then. */
const BY = "(Drag: Exclude in Spectra, or Exclude by id or range)";

section("limits that a model does not have", async () => {
  for (const viewport of [{ width: 1024, height: 768 }, { width: 768, height: 1024 }]) {
    const size = `${viewport.width}x${viewport.height}`;
    const context = await newContext({ viewport });
    const page = await go(context, "/?pre=none&lv=2");
    check(`${size}: beer has every limit`, /No (T²|Q) limit/.test(await page.textContent("#outliers-hint")), false);
    const room = () => page.evaluate(() => [...document.querySelectorAll("#outliers-hint ~ [data-room]")].map((node) => /No T² limit( for the calibration)?|$/.exec(node.dataset.room)[0] + (/No Q limit/.test(node.dataset.room) ? "No Q limit" : "")));
    check(`${size}: ... with room for the text that a result without a Q limit has; not for one without a T² limit, which its rows do not allow`, await room(), ["", "No Q limit"]);
    await openCsv(page, twoBands, "two bands.csv");
    await page.evaluate(() => { const lv = document.getElementById("lv"); lv.value = "2"; lv.dispatchEvent(new Event("change", { bubbles: true })); });
    await idle(page);
    const hint = await page.textContent("#outliers-hint");
    check(`${size}: the outlier plot says that there is no Q limit, and why`, [hint.includes(NO_Q), /Q by Jackson/.test(hint), /T² for a calibration and for a new/.test(hint)], [true, false, true]);
    check(`${size}: ... and stays within the page`, await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    const saved = await save(page);
    await page.evaluate(() => { document.getElementById("exclude-id").value = "B1"; document.getElementById("exclude-id-button").click(); });
    await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length === 1 && !document.body.dataset.busy, null, { timeout: 30000 });
    await idle(page);
    check(`${size}: ... 11 calibration rows are too few for the T² limit of 10 components: room for that too`, (await room()).filter((text) => /T²/.test(text)).sort(), ["No T² limit", "No T² limit for the calibration", "No T² limit for the calibrationNo Q limit", "No T² limitNo Q limit"]);
    const view = await watched(context);
    await view.goto(`${origin}/monitor.html`);
    await view.waitForFunction(() => globalThis.patworksMonitor);
    const file = { name: "two bands.csv", mimeType: "text/csv", buffer: Buffer.from(twoBands) };
    await calibrated(view, saved, "two.json", file);
    await view.setInputFiles("#seq-files", file);
    await view.waitForFunction(() => /two bands/i.test(document.getElementById("seq-source").textContent));
    await view.click("#chart-run");
    await view.waitForFunction(() => document.getElementById("chart-text").textContent !== "", null, { timeout: 60000 });
    const text = await view.textContent("#chart-text");
    check(`${size}: the Monitoring view says it too, and counts nothing beyond a limit that is not there`, [text.includes(NO_Q), /Q beyond its limit/.test(text), /T² beyond its limit: \d+/.test(text), /undefined for this model/.test(await view.textContent("#chart-limits"))], [true, false, true, true]);
    check(`${size}: ... and stays within the page`, await view.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    await context.close();
  }
});

// ---------------------------------------------------------------- spectra with gaps
/** Beer with gaps, as a CSV file: s = 48271 s mod 2147483647 from 7 over the values in order, a gap where s / 2147483647 < 0.02, and the first two. */
const beer = pw.Dataset.fromStudy(JSON.parse(readFileSync(new URL("../web/data/beer.json", import.meta.url), "utf8")));
const gapped = (() => {
  const X = Float64Array.from(beer.X);
  let s = 7;
  for (let i = 0; i < X.length; i++) {
    s = (s * 48271) % 2147483647;
    if (i < 2 || s / 2147483647 < 0.02) X[i] = NaN;
  }
  return new pw.Dataset({ ...beer, X });
})();
const csvOf = ({ ids, roles, y, axis, X }, response) =>
  `${["id", "role", response, ...axis].join(",")}\n${ids.map((id, i) => [id, roles[i], Number.isNaN(y[i]) ? "" : y[i], ...Array.from(X.subarray(i * axis.length, (i + 1) * axis.length), (v) => (Number.isNaN(v) ? "" : v))].join(",")).join("\n")}\n`;
const beerGaps = csvOf(gapped, "original extract (% Plato)");
await pw.load({ module: readFileSync(new URL("../web/pkg/patworks_wasm_bg.wasm", import.meta.url)) });
/** What the page asked of a file, answered with `button`; then, when it is opened, at rest. */
const asked = async (page, files, button = "ask-yes", input = "#spectra-open") => {
  await page.setInputFiles(input, files);
  await page.waitForSelector("#ask[open]", { timeout: 60000 });
  const [question, yes] = await page.evaluate(() => [document.querySelector("#ask p").textContent, document.getElementById("ask-yes").textContent]);
  await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await page.click(`#${button}`);
  await page.waitForFunction(() => document.getElementById("file-status").textContent && !document.body.dataset.busy, null, { timeout: 60000 });
  await idle(page);
  return { question, yes, status: await page.textContent("#file-status") };
};
const asFile = (content, name) => ({ name, mimeType: "text/csv", buffer: Buffer.from(content) });
const choose = async (page, id, value) => {
  await page.selectOption(`#${id}`, value);
  await idle(page);
};
const numbers = (page) => page.evaluate(() => { const { rmsecv, rmsep } = globalThis.patworksPage.numbers(); return [rmsecv, rmsep]; });
const near = (values, wanted, tolerance = 1e-9) => values.length === wanted.length && values.every((v, i) => Math.abs(v - wanted[i]) <= tolerance);
const FILLED = [1.1780277741, 0.7556483495];
const OWN = [1.6644251671, 0.8074628965];
/** "Run it here": what the page says of it. */
const ranCode = async (page) => {
  await page.evaluate(() => { document.getElementById("code-status").textContent = ""; document.getElementById("code-run").click(); });
  await page.waitForFunction(() => /results|could not|Stopped|error/i.test(document.getElementById("code-status").textContent), null, { timeout: 120000 });
  return page.textContent("#code-status");
};
/** Code in the script cell: what its last line prints. */
const inCell = async (page, code) => {
  await page.evaluate((text) => { for (let e = document.getElementById("script"); e; e = e.parentElement) if (e.tagName === "DETAILS") e.open = true; const s = document.getElementById("script"); s.value = text; s.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("script-run").click(); }, code);
  await page.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 120000 });
  return page.locator("#script-output pre").last().textContent();
};
const openRecipe = async (page, recipe, name) => {
  await page.setInputFiles("#recipe-open", { name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(recipe)) });
  await page.waitForFunction((file) => document.getElementById("file-status").textContent.includes(file) && !document.body.dataset.busy, name, { timeout: 60000 });
  await idle(page);
  return page.textContent("#file-status");
};
/** A recipe whose first step fills the gaps with the mean of the calibration spectra, in every fold. */
const meanRecipe = pw.recipe({
  study: beer,
  window: [400, 2250],
  template: pw.pipeline(pw.fittedImputerStep({ strategy: "mean" }), pw.snv(), pw.pls({ components: 4, scale: false })),
  validation: { method: "venetian", folds: 5, blockSize: 1 },
});
delete meanRecipe.study.sha256;
const openAll = (page) => page.evaluate(() => { for (const d of document.querySelectorAll("details")) d.open = true; });
const checked = async (page, button, kind) => {
  await page.evaluate((id) => document.getElementById(id).click(), button);
  await page.waitForFunction((k) => globalThis.patworksModelChecks.running() === null && globalThis.patworksModelChecks.results()[k], kind, { timeout: 120000 });
  return page.evaluate((k) => globalThis.patworksModelChecks.results()[k].data, kind);
};
/** The comparison's RMSECV of SNV and PLS with 4 components, from its code run by hand. */
const compared = async (page) => {
  await checked(page, "grid-run", "grid");
  return page.evaluate(() => {
    const { data } = globalThis.patworksModelChecks.results().grid;
    const found = [];
    const walk = (value) => {
      if (!value || typeof value !== "object") return;
      if (value.curve || value.rmsecv) found.push(value);
      Object.values(value).forEach(walk);
    };
    walk(data);
    return found.map((v) => [v.token ?? v.label ?? v.name ?? v.id ?? null, v.model ?? null, Array.from(v.rmsecv ?? v.curve?.rmse ?? v.curve ?? []).slice(0, 5)]);
  });
};

section("gaps, without a page", async () => {
  const N = NaN;
  const found = spectraGaps({ axis: [1, 2, 3, 4, 5, 6, 7], rows: 3, cols: 7, X: Float64Array.from([N, 1, N, N, 1, 1, N, N, N, 1, N, 1, 1, N, N, 1, 1, N, 1, 1, N]) });
  check("the gaps of three spectra: ends without a value anywhere are left out, the rest has places", [found.ends, [...found.cells], found.count, found.spectra, found.longest, found.nowhere], [[1, 1], [1, 2, 5, 7, 12], 5, 3, { points: 2, from: 3, to: 4 }, [[4, 4]]]);
  check("spectra without gaps have none", spectraGaps({ axis: [1, 2], rows: 1, cols: 2, X: Float64Array.of(1, 2) }), null);
  const parts = gapsOfParts({ roles: ["calibration", "test", "calibration"], cols: 5 }, found.cells);
  check("... and their places in the calibration and the test part", [[...parts.cal], [...parts.test]], [[1, 2, 7], [0, 2]]);
  // Seven rows' gaps in five columns: 11 has none, 12 and 13 have values in test spectra only, 14 in none, 15 in a calibration spectrum only.
  const taught = { roles: ["calibration", "test", "calibration", "test"], cols: 5, axis: [11, 12, 13, 14, 15] };
  check("the runs that no calibration spectrum has, and a test spectrum has", onlyInTest(taught, [1, 2, 3, 8, 9, 11, 12, 13, 14, 18, 19]), [[12, 13]]);
  check("... also at both ends, and none without test spectra", [onlyInTest(taught, [0, 4, 10, 14]), onlyInTest({ ...taught, roles: Array(4).fill("calibration") }, [1, 6, 11, 16])], [[[11, 11], [15, 15]], []]);
  const of = (more) => ({ ends: [0, 0], count: 312, spectra: 14, longest: { points: 6, from: 1200, to: 1210 }, nowhere: [], ...more });
  const LINE = "They can be filled with a straight line between the neighbouring values of the same spectrum (at its ends: with the nearest value).";
  for (const [what, gaps, wanted] of [
    ["several gaps", of({}), `312 points without a value (gaps) in 14 of 60 spectra; the longest gap is 6 points (1200 to 1210 nm). ${LINE}`],
    ["one", of({ count: 1, spectra: 1, longest: { points: 1, from: 5, to: 5 } }), `1 point without a value (a gap) in 1 of 60 spectra. ${LINE.replace("They", "It")}`],
    ["10 points in a row", of({ longest: { points: 10, from: 1, to: 10 } }), `312 points without a value (gaps) in 14 of 60 spectra; the longest gap is 10 points (1 to 10 nm). ${LINE}`],
    ["11 points in a row", of({ longest: { points: 11, from: 1, to: 11 } }), `312 points without a value (gaps) in 14 of 60 spectra; the longest gap is 11 points (1 to 11 nm). ${LINE} A straight line may hide a peak there.`],
    ["a range missing everywhere", of({ nowhere: [[1200, 1258]] }), `312 points without a value (gaps) in 14 of 60 spectra; the longest gap is 6 points (1200 to 1210 nm). ${LINE} 1200 to 1258 nm has no value in any spectrum; exclude that range ${BY} if the model should not use it.`],
    ["ends", of({ ends: [1, 3] }), `312 points without a value (gaps) in 14 of 60 spectra; the longest gap is 6 points (1200 to 1210 nm). ${LINE} The first point and the last 3 points of the axis have no value in any spectrum and are left out.`],
    ["ends only", of({ ends: [0, 2], count: 0, spectra: 0, longest: null }), "no value at the last 2 points of the axis in any spectrum. They can be left out, like a smaller window."],
  ]) check(`the question: ${what}`, gapWords(gaps, { rows: 60, unit: "nm" }).question, wanted);
  const ranges = [of({ nowhere: [[1200, 1258]] }), { rows: 60, unit: "nm", untaught: [[1300, 1300], [1310, 1320]] }];
  const [both, withRecipe] = [gapWords(...ranges), gapWords(ranges[0], { ...ranges[1], recipe: "Preprocessing" })];
  const NAMED = ` 1200 to 1258 nm has no value in any spectrum; exclude that range ${BY} if the model should not use it. 1300 nm, 1310 to 1320 nm have no value in any calibration spectrum; exclude those ranges ${BY} if the model should not use them.`;
  check("ranges that only test spectra have are named, in the question and in both lines of what became of the gaps", [both.question, both.filled, both.own].map((said) => said.endsWith(NAMED)), [true, true, true]);
  const WAY = (those, them) => `; the recipe in use has its own choice of variables: if the model should not use ${those}, narrow the window, or use the controls instead (under Preprocessing) and exclude ${them} there.`;
  const INSTEAD = ` 1200 to 1258 nm has no value in any spectrum${WAY("that range", "it")} 1300 nm, 1310 to 1320 nm have no value in any calibration spectrum${WAY("those ranges", "them")}`;
  check("... and with a recipe in use, whether it fills them itself or not, what works then: no control that would refuse", [withRecipe.filled, withRecipe.own].map((said) => [said.endsWith(INSTEAD), said.includes(BY)]), [[true, false], [true, false]]);
});

section("beer with gaps", async () => {
  for (const viewport of [{ width: 1024, height: 768 }, { width: 768, height: 1024 }]) {
    const size = `${viewport.width}x${viewport.height}`;
    const context = await newContext({ viewport });
    const page = await go(context, "/?pre=snv&lv=4");
    const before = await whole(page);
    const file = asFile(beerGaps, "beer-gaps.csv");
    const cancelled = await asked(page, file, "ask-no");
    check(`${size}: the page asks once, and says what it would do`, [cancelled.question, cancelled.yes], [
      "beer-gaps.csv has 1128 points without a value (gaps) in 60 of 60 spectra; the longest gap is 2 points (400 to 402). They can be filled with a straight line between the neighbouring values of the same spectrum (at its ends: with the nearest value).", "Fill and open",
    ]);
    check(`${size}: Cancel opens nothing`, [cancelled.status, (await whole(page)) === before, await page.evaluate(() => globalThis.patworksPage.split().key)], ["beer-gaps.csv was not opened: its gaps were not filled. Nothing changed.", true, "beer"]);
    const { status } = await asked(page, file);
    const FILL = "1128 points without a value (gaps) in 60 spectra are filled with a straight line between the neighbouring values of the same spectrum.";
    check(`${size}: opened, the status line and the line of the study say what was filled`, [status.includes(FILL), (await page.textContent("#lede")).includes(FILL)], [true, true]);
    await choose(page, "lv", "4");
    check(`${size}: filled along each spectrum, SNV and 4 LV: ${FILLED.join(" and ")}`, near(await numbers(page), FILLED));
    check(`${size}: ... and the page stays within its width`, await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    await context.close();
  }
});

section("gaps in every route that fits the model", async () => {
  const context = await newContext();
  const page = await go(context, "/?pre=snv&lv=4");
  await asked(page, asFile(beerGaps, "beer-gaps.csv"));
  await choose(page, "lv", "4");
  await openAll(page);
  await page.waitForFunction(() => globalThis.patworksModelChecks && globalThis.patworksTransfer);
  const second = csvOf({ ...beer, X: beer.X.map((v, i) => 1.03 * v + 0.01 + 0.002 * Math.sin((i % beer.cols) / 40)) }, "original extract (% Plato)");
  await page.setInputFiles("#transfer-open", asFile(second, "second.csv"));
  await page.waitForFunction(() => globalThis.patworksTransfer.secondary());
  const standards = Array.from({ length: 10 }, (_, k) => `C${4 * k + 1}`);
  await page.selectOption("#transfer-method", "DirectStandardization");
  await page.selectOption("#transfer-std-mode", "list");
  await page.fill("#transfer-std-ids", standards.join(", "));
  const routes = {};
  for (const [what, wanted] of [["filled", FILLED], ["own", OWN]]) {
    const own = what === "own";
    if (own) {
      const status = await openRecipe(page, meanRecipe, "mean.json");
      check("a recipe whose first step fills gaps is opened", /^Opened mean\.json/.test(status));
      const LEFT = "1128 points without a value (gaps) in 60 spectra are left as in the file: the first step of this model fills the gaps itself, in every fold.";
      check("... and the line of the study says that it fills them, no longer that a straight line does", await page.textContent("#lede").then((line) => [line.includes(LEFT), line.includes("straight line")]), [true, false]);
      check("... as the code does", await page.textContent("#code").then((code) => [code.includes(`// ${LEFT}`), code.includes("straight line")]), [true, false]);
      check("... and the card says that it gets the gaps", (await page.textContent("#recipe-steps")).includes("The first step fills the gaps of these spectra itself, in every fold: it gets them as they are in the file."));
    }
    const name = own ? "a recipe with its own mean" : "filled at opening";
    check(`${name}: the fit gives ${wanted.join(" and ")}`, near(await numbers(page), wanted));
    check(`${name}: Run it here gives the same`, /^Same results: .* 0\.0e\+0 /.test(await ranCode(page)));
    const code = await page.textContent("#code");
    check(`${name}: the code ${own ? "leaves the gaps to the first step, and says so" : "fills them"}`, [/strategy: "interpolate"/.test(code), /the first step of this model fills the gaps itself/.test(code)], [!own, own]);
    await page.selectOption("#perm-count", "99");
    const perm = await checked(page, "perm-run", "permutation");
    check(`${name}: the permutation test starts from it`, near([perm.observedStatistic], [wanted[0]]));
    if (own) {
      await page.evaluate(() => document.getElementById("ipls-run").click());
      check(`${name}: interval PLS says why it does not take it`, await page.textContent("#ipls-status"), "Not for this model: interval PLS takes complete spectra, and the first step of this recipe fills the gaps itself.");
      await page.evaluate(() => { const box = document.getElementById("perm-rechoose"); box.checked = true; box.dispatchEvent(new Event("change", { bubbles: true })); });
      const again = await checked(page, "perm-run", "permutation");
      const cal = gapped.role("calibration");
      const cv = await pw.crossValidate(pw.pipeline(pw.fittedImputerStep({ strategy: "mean" }), pw.snv(), pw.pls({ components: again.components ?? 10, scale: false })), cal, { method: "venetian", folds: 5, blockSize: 1 });
      check(`${name}: ... and with the number of components chosen in every shuffle`, near([again.observedStatistic], [Math.min(...Array.from(cv.rmsecv ?? cv.curve.rmse))]) || [again.observedStatistic, Object.keys(again), Object.keys(cv)], true);
      await page.evaluate(() => { const box = document.getElementById("perm-rechoose"); box.checked = false; box.dispatchEvent(new Event("change", { bubbles: true })); });
    } else check(`${name}: interval PLS runs`, (await checked(page, "ipls-run", "intervals")).windows.length > 0);
    const compare = await compared(page);
    check(`${name}: the code of Compare fills the gaps`, /strategy: "interpolate"/.test(await page.textContent("#grid-code")));
    routes[what] = compare;
    // Sample diagnostics: the leverages of the same model, computed here.
    const data = own ? gapped : await (await pw.fittedImputer({ strategy: "interpolate" }).fit(gapped)).transform(gapped);
    const complete = own ? await (await pw.fittedImputer({ strategy: "mean" }).fit(data.role("calibration"))).transform(data) : data;
    const direct = await (await pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })).fit(complete.role("calibration"))).sampleDiagnostics(complete);
    await page.waitForFunction(() => globalThis.patworksPage.diagnostics()?.fresh, null, { timeout: 60000 });
    const card = await page.evaluate(() => globalThis.patworksPage.diagnostics().rows.map((row) => [row.id, row.leverage]));
    const leverages = new Map(direct.rows.map((row) => [row.id, row.leverage]));
    check(`${name}: Sample diagnostics has the leverages of that model`, card.length === 60 && card.every(([id, v]) => Math.abs(v - leverages.get(id)) < 1e-9));
    // Calibration transfer: the primary's own RMSEP, and the card's code gives the card's numbers.
    await page.evaluate(() => document.getElementById("transfer-run").click());
    await page.waitForFunction(() => globalThis.patworksTransfer.running() === null && globalThis.patworksTransfer.result() && !globalThis.patworksTransfer.result().stale, null, { timeout: 120000 });
    await page.evaluate(() => globalThis.patworksTransfer.scored());
    await page.waitForFunction(() => globalThis.patworksTransfer.result().rmsep?.primary, null, { timeout: 60000 });
    const moved = await page.evaluate(() => globalThis.patworksTransfer.result());
    check(`${name}: Calibration transfer transfers that model`, near([moved.rmsep.primary.rmse], [wanted[1]]));
    const printed = JSON.parse(await inCell(page, moved.code.replace(/\n\(\{ rmsep, transfer: transfer\.describe\(\) \}\);$/, "\nprint(JSON.stringify(rmsep));")));
    check(`${name}: ... and its code gives the card's numbers`, near(Object.values(printed), [moved.rmsep.primary, moved.rmsep.untransferred, moved.rmsep.transferred].filter(Boolean).map((v) => v.rmse), 1e-10) || printed, true);
    routes[`${what} transferred`] = moved.rmsep.transferred.rmse;
  }
  // The same filling as a second step never sees a gap.
  const LATE = "Step 2 (FittedImputer) finds no gaps here: only a first step gets them. Those of these spectra were filled with straight lines when the file was opened.";
  const late = pw.recipe({ study: beer, window: [400, 2250], template: pw.pipeline(pw.snv(), pw.fittedImputerStep({ strategy: "mean" }), pw.pls({ components: 4, scale: false })), validation: { method: "venetian", folds: 5, blockSize: 1 } });
  delete late.study.sha256;
  await openRecipe(page, late, "late.json");
  check("a recipe that fills gaps in its second step has the numbers of the filled spectra, and the card says why", [near(await numbers(page), FILLED), (await page.textContent("#recipe-steps")).includes(LATE)], [true, true]);
  check("... and the line of the study says again that a straight line fills them", (await page.textContent("#lede")).includes("60 spectra are filled with a straight line"));
  await openRecipe(page, meanRecipe, "mean.json");
  await click(page, "recipe-leave");
  check("... as it does when the controls are used again after a recipe that fills them itself", (await page.textContent("#lede")).includes("60 spectra are filled with a straight line"));
  await click(page, "study-beer");
  await openRecipe(page, late, "late.json");
  check("on spectra without gaps the card has no word about them", /gaps/.test(await page.textContent("#recipe-steps")), false);
  check("Compare fits its own candidates on the filled spectra in both cases", [routes.filled.length > 0, JSON.stringify(routes.filled) === JSON.stringify(routes.own), JSON.stringify(routes.filled).includes("1.17802777")], [true, true, true]);
  await context.close();
});

section("gaps and a split, batches or classes", async () => {
  const context = await newContext();
  const page = await go(context, "/?pre=snv&lv=4");
  // Beer again, but every spectrum a calibration row: the page chooses the test set, on the filled spectra.
  await asked(page, asFile(csvOf({ ...gapped, roles: gapped.roles.map(() => "calibration") }, "original extract (% Plato)"), "undivided.csv"));
  await click(page, "split-toggle");
  await page.waitForFunction(() => globalThis.patworksPage.split().card);
  await page.fill("#split-test", "20");
  await page.click("#split-preview");
  await applySplitCard(page, { blind: false });
  await choose(page, "lv", "4");
  const chosen = await page.evaluate(() => globalThis.patworksPage.split().split.testIds);
  const SPLIT = /^Same results: the same split from selectSamples \(20 test\), 40 cross-validation and 20 test predictions, largest difference from the plots 0\.0e\+0 /;
  check("a split chosen in the page: its test set", chosen.length, 20);
  check("... and Run it here chooses it again", SPLIT.test(await ranCode(page)));
  await openRecipe(page, meanRecipe, "mean.json");
  const rows = new pw.Dataset({ ...gapped, roles: gapped.ids.map((id) => (chosen.includes(id) ? "test" : "calibration")) });
  const template = pw.pipeline(pw.fittedImputerStep({ strategy: "mean" }), pw.snv(), pw.pls({ components: 4, scale: false }));
  const direct = [(await pw.crossValidate(template, rows.role("calibration"), { method: "venetian", folds: 5, blockSize: 1 })).rmse];
  direct.push((await pw.evaluate(rows.role("test"), await (await template.fit(rows.role("calibration"))).predict(rows.role("test")))).rmse);
  await choose(page, "lv", "4");
  check("a recipe that fills gaps itself gets them back in the split, too", near(await numbers(page), direct));
  check("... and Run it here: the split on the filled spectra, the model on those with gaps", [SPLIT.test(await ranCode(page)), /const filled = /.test(await page.textContent("#code"))], [true, true]);
  check("... and the code says what is filled for the split alone", /spectra are filled with a straight line[^]*const complete = [^]*\/\/ Filled for the split alone: the first step of this model fills the gaps itself/.test(await page.textContent("#code")));
  await context.close();

  // Classes: made from the response at a cut point; and a file with a column of batches.
  const classed = pw.recipe({
    study: new pw.Dataset({ ...beer, classes: Array.from(beer.y, (y) => (y < 11 ? "< 11" : "≥ 11")), className: "original extract class" }),
    window: [400, 2250],
    template: pw.pipeline(pw.fittedImputerStep({ strategy: "mean" }), pw.snv(), pw.plsda({ components: 3 })),
    validation: { method: "venetian", folds: 5, blockSize: 1 },
  });
  delete classed.study.sha256;
  classed.classDefinition = { token: "cut:11", from: "original extract", unit: "% Plato", cuts: [11] };
  const other = await go(await newContext(), "/?pre=snv&lv=4");
  await asked(other, asFile(beerGaps, "beer-gaps.csv"));
  await openRecipe(other, classed, "classes.json");
  check("PLS-DA of a recipe that fills gaps itself: Run it here gives the same classes", /^Same results: .* 0 different; .* 0\.0e\+0;/.test(await ranCode(other)));
  await asked(other, asFile(beerGaps.split("\n").map((line, i) => (line ? line.replace(/^([^,]*),/, i ? `$1,B${Math.ceil(i / 6)},` : "$1,batch,") : line)).join("\n"), "batches.csv"));
  await choose(other, "lv", "4");
  check("a file with batches and gaps: Run it here gives the same", /^Same results/.test(await ranCode(other)));
  await other.context().close();
});

/** The made-up study with gaps of its own: M1 at three points in a row, M2 on both sides of a single value, M4 (test) at its first point. */
const holed = (change = () => {}) => {
  const lines = table.trim().split("\n").map((line) => line.split(","));
  const at = (row, column) => 3 + column;
  for (const [row, column] of [[1, 10], [1, 11], [1, 12], [2, 20], [2, 22], [4, 0]]) lines[row][at(row, column)] = "";
  for (let c = 0; c < 40; c++) if (lines[1][3 + c] !== "") lines[1][3 + c] = String(Number(lines[1][3 + c]) + 2);
  change(lines);
  return `${lines.map((line) => line.join(",")).join("\n")}\n`;
};

section("gaps in the plot of the spectra", async () => {
  for (const viewport of [{ width: 1024, height: 768 }, { width: 768, height: 1024 }]) {
    const size = `${viewport.width}x${viewport.height}`;
    const context = await newContext({ viewport });
    // What is drawn: every path of every plot, as its moves (m), lines (l) and dots (a). (A plot is drawn on a canvas of its own first.)
    await context.addInitScript(() => {
      const drawn = (globalThis.drawnPaths = []);
      const of = CanvasRenderingContext2D.prototype;
      let path = "";
      for (const [name, letter] of [["moveTo", "m"], ["lineTo", "l"], ["arc", "a"]]) {
        const own = of[name];
        of[name] = function (...args) { path += letter; return own.apply(this, args); };
      }
      const { beginPath, stroke } = of;
      of.beginPath = function () { path = ""; return beginPath.call(this); };
      of.stroke = function (...args) { drawn.push(path.replace(/l+/g, (run) => `l${run.length}`)); return stroke.apply(this, args); };
    });
    const page = await go(context, "/?pre=none&lv=2");
    const { status } = await asked(page, asFile(holed(), "holed.csv"));
    check(`${size}: opened`, /^Opened holed\.csv: .* 6 points without a value \(gaps\) in 3 spectra are filled /.test(status) || status);
    const redraw = async () => {
      await page.evaluate(() => { globalThis.drawnPaths.length = 0; document.getElementById("chart-spectra").scrollIntoView({ block: "center" }); });
      await page.setViewportSize({ width: viewport.width - 4, height: viewport.height });
      await page.waitForFunction(() => globalThis.drawnPaths.length >= 32);
      await page.setViewportSize(viewport);
      await idle(page);
      return page.evaluate(() => globalThis.drawnPaths);
    };
    const raw = await redraw();
    check(`${size}: the line breaks at three points, at two with a value alone between them (a dot), and at the first point`, [...["ml9ml26", "ml19maml16", "ml38"].map((path) => raw.includes(path)), raw.filter((path) => path === "ml39").length >= 29], [true, true, true, true]);
    const tip = async (index, column) => {
      // (A recipe opened goes to a stage of its own, and in stages what became of a file is said over the page.)
      await onScreen(page, "#chart-spectra");
      await page.evaluate(() => { if ("message" in document.documentElement.dataset) document.getElementById("status-close").click(); document.getElementById("chart-spectra").scrollIntoView({ block: "center" }); });
      const place = await page.evaluate(([i, c]) => { const { axis, cal } = globalThis.patworksPage.spectra(); return globalThis.patworksPage.at("spectra", axis[c]).x + "|" + cal[i * axis.length + c]; }, [index, column]);
      const [x, value] = place.split("|").map(Number);
      const box = await page.locator("#chart-spectra").boundingBox();
      // Down the plot until this spectrum is the nearest.
      for (let y = box.y + 15; y < box.y + box.height - 45; y += 4) {
        await page.mouse.move(x, y);
        const text = await page.evaluate(() => (document.getElementById("tooltip").hidden ? "" : document.getElementById("tooltip").textContent));
        if (text.includes(index === 0 ? "M1" : "M2")) return [text, value];
      }
      return ["", value];
    };
    const [over, value] = await tip(0, 11);
    check(`${size}: the tooltip over a gap says that it was filled, and with what`, over.includes(`gap (filled with ${value.toFixed(4)})`) || over);
    const [beside] = await tip(0, 14);
    check(`${size}: ... and beside it has the value`, [beside.includes("M1"), beside.includes("gap (")], [true, false]);
    await openRecipe(page, { ...meanRecipe, input: { ...meanRecipe.input, window: { from: 1100, to: 1490 }, axisUnit: null }, study: { name: "x" } }, "mean.json");
    await page.evaluate(() => { const raw = document.getElementById("view-raw"); if (!raw.checked) raw.click(); });
    await idle(page);
    const [itself] = await tip(0, 11);
    check(`${size}: ... or that the model fills it itself`, itself.includes("gap (filled by the model's first step)") || itself);
    await page.evaluate(() => document.getElementById("view-model").click());
    await idle(page);
    check(`${size}: the view of what the model gets has no breaks`, (await redraw()).filter((path) => /^(ml9ml26|ml19maml16|ml38)$/.test(path)), []);
    check(`${size}: the page stays within its width`, await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    await context.close();
  }
});

section("the texts where they stand", async () => {
  const context = await newContext();
  const page = await go(context, "/?pre=snv&lv=4");
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  // The longest question: gaps nobody has a value for, ones that only test spectra have, and both ends.
  const worst = holed((lines) => {
    for (const line of lines.slice(1)) {
      for (const c of [0, 38, 39, 10, 12, 14, 16, 18, 20]) line[3 + c] = "";
      if (line[1] === "calibration") for (const c of [24, 26, 28, 30, 32]) line[3 + c] = "";
    }
  });
  const LONG = `exclude those ranges ${BY} if the model should not use them.`;
  const file = "made-up-spectra-of-the-second-instrument-2026-12-24.csv";
  for (const size of [{ width: 1024, height: 768 }, { width: 768, height: 1024 }]) {
    const of = `${size.width}x${size.height}`;
    await page.setViewportSize(size);
    await onScreen(page, "#lede");
    await page.setInputFiles("#spectra-open", asFile(worst, file));
    await page.waitForSelector("#ask[open]", { timeout: 60000 });
    const question = await page.evaluate(() => {
      const [box, ...buttons] = ["ask", "ask-yes", "ask-no"].map((id) => document.getElementById(id).getBoundingClientRect());
      const text = document.getElementById("ask-text");
      return { said: text.textContent, inside: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight, middle: Math.abs(box.left + box.right - innerWidth) <= 1, whole: text.scrollWidth <= text.clientWidth, buttons: buttons.every((one) => one.bottom <= box.bottom && one.height >= 44) };
    });
    check(`${of}: the longest question names the controls, stands in the middle of the window, whole, with both buttons (as high as a finger needs in stages)`, { ...question, said: question.said.split(LONG).length - 1, buttons: question.buttons || !inStages }, { said: 2, inside: true, middle: true, whole: true, buttons: true });
    await page.click("#ask-yes");
    await page.waitForFunction((name) => document.getElementById("file-status").textContent.startsWith(`Opened ${name}`) && !document.body.dataset.busy, file, { timeout: 60000 });
    await idle(page);
    const line = await page.evaluate(() => {
      const [text, close, bar] = ["file-status", "status-close", "model-bar"].map((id) => document.getElementById(id));
      const box = text.getBoundingClientRect();
      if (document.documentElement.dataset.view !== "stages") return { said: text.textContent, wide: text.scrollWidth <= text.clientWidth };
      const on = close.getBoundingClientRect();
      return { said: text.textContent, wide: text.scrollWidth <= text.clientWidth, shown: "message" in document.documentElement.dataset, over: box.top > innerHeight / 3 && box.bottom <= bar.getBoundingClientRect().top, all: text.scrollHeight <= text.clientHeight || getComputedStyle(text).overflowY === "auto", close: close.contains(document.elementFromPoint(on.x + 22, on.y + 22)) && on.height >= 44 };
    });
    check(`${of}: the status line names them too, and fits the window${inStages ? ": over the page and above the bar, with its Close" : ""}`, { ...line, said: line.said.split(LONG).length - 1 }, { said: 2, wide: true, ...(inStages ? { shown: true, over: true, all: true, close: true } : {}) });
    if (inStages) await page.click("#status-close");
    await onScreen(page, "#lede");
    check(`${of}: ... as does the line of the study${inStages ? ", at the end of Data" : ""}`, [await page.evaluate((long) => { const line = document.getElementById("lede"); return [line.textContent.split(long).length - 1, line.checkVisibility() && line.scrollWidth <= line.clientWidth, Boolean(line.closest("#stage-about"))]; }, LONG), await wide()], [[2, true, inStages], true]);
    // Who fills the gaps changes with the result of a recipe that does it itself: nothing under that line moves then, nor when the controls are used again.
    // (In one page the status line stands beside it, and moves what is under both when it says more.)
    const under = () => page.evaluate(() => document.getElementById("lede").parentElement.offsetHeight);
    const during = async (change, comes) => {
      await page.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
      const [posted, was] = await page.evaluate(() => [globalThis.patworksPage.engine().posted, document.getElementById("lede").textContent]);
      await change();
      await page.waitForFunction((count) => globalThis.patworksPage.engine().posted > count, posted, { timeout: 30000 });
      await page.waitForTimeout(100);
      await onScreen(page, "#lede");
      const before = [await under(), (await page.textContent("#lede")) === was];
      await page.evaluate(() => globalThis.patworksPage.slowWorker());
      await page.waitForFunction(comes, null, { timeout: 60000 });
      await idle(page);
      await onScreen(page, "#lede");
      return [before[1], (await page.textContent("#lede")) !== was, (await under()) - before[0]];
    };
    const own = pw.recipe({ study: beer, window: [1110, 1470], template: pw.pipeline(pw.fittedImputerStep({ strategy: "interpolate" }), pw.snv(), pw.pls({ components: 4, scale: false })), validation: { method: "venetian", folds: 5, blockSize: 1 } });
    own.study = { name: "x" };
    own.input = { ...own.input, window: { from: 1110, to: 1470 }, axisUnit: null }; // (along each spectrum: some points have a value in no spectrum)
    await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
    const opened = await during(() => page.setInputFiles("#recipe-open", asFile(JSON.stringify(own), "mean.json")), () => /^Opened mean\.json/.test(document.getElementById("file-status").textContent));
    const left = await during(() => page.evaluate(() => document.getElementById("recipe-leave").click()), () => globalThis.patworksPage.state().recipe === null && !document.body.dataset.busy);
    // A recipe that does not, but takes no exclusions: the line names what works then.
    const other = { ...own, steps: pw.recipe({ study: beer, window: [1110, 1470], template: pw.pipeline(pw.snv(), pw.snv(), pw.pls({ components: 4, scale: false })), validation: { method: "venetian", folds: 5, blockSize: 1 } }).steps };
    const only = await during(() => page.setInputFiles("#recipe-open", asFile(JSON.stringify(other), "other.json")), () => /^Opened other\.json/.test(document.getElementById("file-status").textContent));
    const said = await page.textContent("#lede").then((line) => [line.split(`or use the controls instead (under Preprocessing${inStages ? " in stage 4 Preprocess" : ""}) and exclude them there`).length - 1, line.includes(BY)]);
    const back = await during(() => page.evaluate(() => document.getElementById("recipe-leave").click()), () => globalThis.patworksPage.state().recipe === null && !document.body.dataset.busy);
    check(`${of}: a recipe that leaves them filled: the line of the study names what works with a recipe in use (the window, or the controls instead), and nothing under it moves`, [only, said, back], [[true, true, 0], [2, false], [true, true, 0]]);
    check(`${of}: a recipe that fills the gaps itself, opened and left: the line of the study changes with the result, and nothing under it moves`, [opened, left], [[true, true, 0], [true, true, 0]]);
    // A result without a Q limit, and one with it.
    await openCsv(page, twoBands, "two bands.csv");
    for (const model of ["pcr", "pls"]) await choose(page, "model", model); // (that the rank limits the components has its room once it was said)
    const moved = await movedByResults(page, { changes: [["lv", "1"], ["lv", "2"], ["model", "pcr"], ["lv", "1"], ["model", "pls"]], widths: [size.width, 375], wide: [size.width], ...(inStages ? { stages: STAGES.map(({ id }) => id), leave: "#split-card" } : {}) });
    check(`${of}: a model without a Q limit after one that has it, and back, moves no control`, [moved.length, moved.slice(0, 5)], [0, []]);
  }
  await context.close();
});

section("what is no gap, and gaps at the ends", async () => {
  const context = await newContext();
  const page = await go(context, "/?pre=none&lv=2");
  const before = await whole(page);
  const refused = async (change, name) => {
    await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
    await page.setInputFiles("#spectra-open", asFile(holed(change), name));
    await page.waitForFunction((file) => document.getElementById("file-status").textContent.includes(file), name, { timeout: 60000 });
    return page.textContent("#file-status");
  };
  check("infinite values, a missing reference and an empty spectrum are refused, each with its own words, and nothing is asked", [
    await refused((lines) => { lines[3][5] = "Inf"; lines[8][9] = "-Inf"; }, "infinite.csv"),
    await refused((lines) => { lines[3][2] = ""; }, "one.csv"),
    await refused((lines) => { for (const k of [1, 2, 3, 5, 6, 7]) lines[k][2] = ""; }, "six.csv"),
    await refused((lines) => { for (let c = 0; c < 40; c++) lines[7][3 + c] = ""; }, "empty.csv"),
    await refused((lines) => { for (const line of lines.slice(1)) for (let c = 8; c < 40; c++) line[3 + c] = ""; }, "narrow.csv"),
    await page.locator("#ask[open]").count(),
  ], [
    "infinite.csv was not opened: 2 rows have infinite values (M3, M8).",
    "one.csv was not opened: 1 row has no reference value (M3). The page cannot use it yet.",
    "six.csv was not opened: 6 rows have no reference value (M1, M2, M3, M5, M6, …). The page cannot use them yet.",
    "empty.csv was not opened: M7 has no values in its spectrum.",
    "narrow.csv was not opened: its spectra have 8 points with a value; the page needs at least 10.",
    0,
  ]);
  check("... and nothing changed", (await whole(page)) === before);

  // Ends without a value in any spectrum, and nothing else missing.
  const ends = table.trim().split("\n").map((line, i) => { const cells = line.split(","); if (i) for (const c of [0, 38, 39]) cells[3 + c] = ""; return cells.join(","); }).join("\n");
  const only = await asked(page, asFile(ends, "ends.csv"));
  check("ends without a value in any spectrum: left out after a question", [only.question, only.yes, /32 spectra of 37 points/.test(only.status), only.status.includes("The first point and the last 2 points of the axis have no value in any spectrum and are left out.")], [
    "ends.csv has no value at the first point and the last 2 points of the axis in any spectrum. They can be left out, like a smaller window.", "Leave out and open", true, true,
  ]);
  check("... as is the window", await page.evaluate(() => [document.getElementById("window-from").value, document.getElementById("window-to").value]), ["1110", "1470"]);
  check("... and in the code, which fills nothing", [/^Same results/.test(await ranCode(page)), /interpolate/.test(await page.textContent("#code"))], [true, false]);

  // A range in the middle without a value anywhere, long enough to hide a peak, with ends.
  const hole = await asked(page, asFile(holed((lines) => { for (const line of lines.slice(1)) for (const c of [39, ...Array.from({ length: 11 }, (_, k) => 24 + k)]) line[3 + c] = ""; }), "hole.csv"));
  check("a long range without a value anywhere is filled, and named", ["the longest gap is 11 points (1340 to 1440)", "A straight line may hide a peak there.", `1340 to 1440 has no value in any spectrum; exclude that range ${BY} if the model should not use it.`, "The last point of the axis has no value in any spectrum and is left out."].map((text) => hole.question.includes(text)), [true, true, true, true]);
  check("... and Run it here fills it and leaves the end out", [/^Same results/.test(await ranCode(page)), /\.window\(1100, 1480\)/.test(await page.textContent("#code"))], [true, true]);

  // A point that no calibration spectrum has, and a test spectrum has: in the middle, and at the end.
  const untaught = await asked(page, asFile(holed((lines) => { for (const line of lines.slice(1)) if (line[1] === "calibration") for (const c of [30, 39]) line[3 + c] = ""; }), "untaught.csv"));
  const UNTAUGHT = `1400, 1490 have no value in any calibration spectrum; exclude those ranges ${BY} if the model should not use them.`;
  check("points that only test spectra have are named, in the question, the status line and the line of the study", [untaught.question, untaught.status, await page.textContent("#lede")].map((said) => said.includes(UNTAUGHT)), [true, true, true]);
  check("... and stay in the spectra", / 32 spectra of 40 points/.test(untaught.status));
  await onScreen(page, "#lede");
  const inView = await page.evaluate(() => ['label[for="drag-exclude"]', "#curation-form-panel summary", "#curation"].map((one) => document.querySelector(one).checkVisibility()));
  // Under the message that names them, which in stages lies over the page: Drag is free as the page opens, the other one at the latest once scrolled to.
  const size = page.viewportSize();
  const reached = [];
  for (const [width, height] of [[1024, 768], [768, 1024]]) {
    await page.setViewportSize({ width, height });
    reached.push(...(await page.evaluate(() => {
      const free = (one) => { const node = document.querySelector(one), { x, y, width, height } = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(x + width / 2, y + height / 2)); };
      const stages = document.documentElement.dataset.view === "stages";
      scrollTo(0, 0);
      const opens = !stages || ("message" in document.documentElement.dataset && free('label[for="drag-exclude"]'));
      return [opens, ...['label[for="drag-exclude"]', "#curation-form-panel summary"].map((one) => (document.querySelector(one).scrollIntoView({ block: "center" }), free(one)))];
    })));
  }
  await page.setViewportSize(size);
  check("... at 1024 x 768 and 768 x 1024 a tap reaches both controls that they name, with the message still there", reached, Array(6).fill(true));
  const left = () => page.evaluate(() => globalThis.patworksPage.state().excludedRanges);
  await page.evaluate(() => { for (const id of ["range-from", "range-to"]) document.getElementById(id).value = "1400"; document.getElementById("exclude-range-button").click(); });
  await page.waitForFunction(() => globalThis.patworksPage.state().excludedRanges.length === 1, null, { timeout: 30000 });
  await idle(page);
  const typed = await left();
  await page.evaluate(() => document.getElementById("drag-exclude").click());
  await onScreen(page, "#chart-spectra");
  await page.evaluate(() => document.getElementById("chart-spectra").scrollIntoView({ block: "center" }));
  const plot = await page.evaluate(() => { const { x, y, width, height } = document.getElementById("chart-spectra").getBoundingClientRect(); return { x, y: y + height / 2, width }; });
  await page.mouse.move(plot.x + 0.95 * plot.width, plot.y);
  await page.mouse.down();
  await page.mouse.move(plot.x + plot.width - 2, plot.y, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(() => globalThis.patworksPage.state().excludedRanges.length === 2, null, { timeout: 30000 });
  await idle(page);
  check("... neither of the two is hidden with those words, the Curation card is, and each leaves a range out", [inView, typed, (await left()).map(([, to]) => to)], [[true, true, false], [[1400, 1400]], [1400, 1490]]);

  // JCAMP-DX files, where a missing value is a question mark, with a table of reference values.
  const lines = table.trim().split("\n").map((line) => line.split(","));
  const axis = lines[0].slice(3);
  const files = lines.slice(1).map((line, i) => ({ name: `${line[0]}.jdx`, mimeType: "text/plain", buffer: Buffer.from([`##TITLE=${line[0]}`, "##JCAMP-DX=4.24", "##DATA TYPE=NEAR INFRARED SPECTRUM", "##XUNITS=NANOMETERS", "##YUNITS=ABSORBANCE", "##XFACTOR=1", "##YFACTOR=1", `##FIRSTX=${axis[0]}`, `##LASTX=${axis.at(-1)}`, `##NPOINTS=${axis.length}`, `##FIRSTY=${line[3]}`, "##XYDATA=(X++(Y..Y))", ...axis.map((x, j) => `${x} ${i === 4 && (j === 7 || j === 8) ? "?" : line[3 + j]}`), "##END="].join("\n")) }));
  const refs = `file,role,made-up content (%)\n${lines.slice(1).map((line) => `${line[0]}.jdx,${line[1]},${line[2]}`).join("\n")}\n`;
  const set = await asked(page, [...files, asFile(refs, "references.csv")]);
  check("files of one spectrum each, with a table: the same question", [/ have 2 points without a value \(gaps\) in 1 of 32 spectra; the longest gap is 2 points \(1170 to 1180 nm\)\./.test(set.question) || set.question, /2 points without a value \(gaps\) in 1 spectrum are filled/.test(set.status) || set.status], [true, true]);
  check("... and Run it here fills them", /^Same results/.test(await ranCode(page)));
  await context.close();
});

section("saved analyses and the Monitoring view with gaps", async () => {
  const context = await newContext();
  const page = await go(context, "/?pre=snv&lv=4");
  await asked(page, asFile(beerGaps, "beer-gaps.csv"));
  await choose(page, "lv", "4");
  const saved = await save(page);
  const GAPS = { filled: "interpolate", count: 1128, spectra: 60, longest: 2, ends: [0, 0] };
  check("a saved analysis says that gaps were filled, and which", [saved.version, saved.requires, saved.gaps], [4, ["filled-gaps"], GAPS]);
  const recipeShown = () => page.evaluate(() => JSON.parse(document.getElementById("recipe").textContent));
  check("... and the recipe too", (await recipeShown()).input.gaps ?? null, GAPS);
  check("... opened again, its predictions match", / saved predictions match/.test(await openAnalysis(page, saved, "again.json")));
  const at = await whole(page);
  const change = (more) => ({ ...saved, gaps: { ...saved.gaps, ...more } });
  for (const [what, file, wanted] of [
    ["with another count", change({ count: 1127 }), "it was saved with 1127 points filled in 60 spectra, and the page has 1128 points filled in 60 spectra in beer-gaps.csv"],
    ["with points left out at an end", change({ ends: [0, 2] }), "it was saved with 1128 points filled in 60 spectra and 2 points left out at the ends, and the page has 1128 points filled in 60 spectra in beer-gaps.csv"],
    ["filled in another way", change({ filled: "spline" }), "its gaps were filled in a way this page does not have (spline)"],
    ["in no form", change({ count: "many" }), "what it says of its filled gaps is not in a form this page reads"],
    ["that requires them and has none", { ...saved, gaps: undefined }, "it requires filled gaps and does not say which"],
    ["that has them and does not require them", { ...saved, requires: ["batches"] }, "it carries filled gaps but does not list them among what it requires"],
  ]) check(`a file ${what} is refused`, await openAnalysis(page, file, "changed.json"), `changed.json was not opened: ${wanted}. Nothing changed.`);
  check("... and nothing changed", (await whole(page)) === at);
  await openRecipe(page, meanRecipe, "mean.json");
  const own = await save(page);
  const written = await recipeShown();
  check("with a recipe that fills them itself: both are required, and the recipe says that it got them back", [own.requires, written.input.gaps ?? null], [["recipe", "filled-gaps"], { ...GAPS, givenBack: true }]);
  check("... opened again, its predictions match", / saved predictions match/.test(await openAnalysis(page, own, "own.json")));
  check("... with its numbers", near(await numbers(page), OWN));
  check("the recipe it writes opens again", /^Opened recipe\.json/.test(await openRecipe(page, written, "recipe.json")));
  check("... and gives the same", near(await numbers(page), OWN));
  await openRecipe(page, { ...pw.recipe({ study: beer, window: [400, 2250], template: pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false, missingX: "em" })), validation: { method: "venetian", folds: 5, blockSize: 1 } }) }, "em.json").then((status) =>
    check("a recipe whose PLS takes missing values is refused, with the reason", status.includes("PLS with missing values (em) gives no curve over the number of components, which the page shows. A script can still use it"), true));

  // A study locked with that recipe opens with it, and says who fills the gaps; beer, locked with the same recipe, has none.
  const locks = await go(await newContext(), "/?blind=1&pre=snv&lv=4");
  await openRecipe(locks, meanRecipe, "mean.json");
  await click(locks, "reveal");
  await asked(locks, asFile(beerGaps, "beer-gaps.csv"));
  if (!(await locks.evaluate(() => globalThis.patworksPage.state().blind))) await click(locks, "blind");
  await openRecipe(locks, meanRecipe, "mean.json");
  await click(locks, "reveal");
  const gapsOnCard = async () => /The first step fills the gaps of these spectra/.test(await locks.textContent("#recipe-steps"));
  const cards = [await gapsOnCard()];
  await click(locks, "study-beer");
  cards.push(await locks.evaluate(() => globalThis.patworksPage.state().recipe !== null), await gapsOnCard());
  const { status: reopened } = await asked(locks, asFile(beerGaps, "beer-gaps.csv"));
  cards.push(await gapsOnCard());
  check("the card speaks of gaps where there are some, also when two studies open with the same recipe", cards, [true, true, false, true]);
  check("a study locked with a recipe that fills gaps itself: the status line says so, not that a straight line does", [near(await numbers(locks), OWN), / are left as in the file: the first step of this model fills the gaps itself/.test(reopened), /straight line/.test(reopened)], [true, true, false]);
  await locks.context().close();

  const view = await watched(context);
  await view.goto(`${origin}/monitor.html`);
  await view.waitForFunction(() => globalThis.patworksMonitor);
  await inMonitoring(view, saved, own);
  await context.close();
});

/** Lines of a CSV file of spectra: the header and those that `keep` says yes to. */
const linesOf = (csv, keep) => `${csv.trim().split("\n").filter((line, i) => i === 0 || keep(line)).join("\n")}\n`;
/** The Monitoring view with an analysis of filled spectra (`saved`), and with one of a recipe that fills them itself (`own`). */
const inMonitoring = async (view, saved, own) => {
  const rested = () => view.waitForFunction(() => !document.body.dataset.busy, null, { timeout: 60000 });
  /** New spectra charted with the calibration there: the result, and what the view says. */
  const chart = async (csv, name) => {
    await view.setInputFiles("#seq-files", asFile(csv, name));
    await rested();
    await view.click("#chart-run");
    await rested();
    return view.evaluate(() => ({
      ...(({ predictions, gaps, blind, studies, ids } = {}) => ({ predictions, gaps, blind, studies, ids }))(globalThis.patworksMonitor.chart ?? {}),
      status: document.getElementById("chart-status").textContent,
      text: document.getElementById("chart-text").textContent,
      source: document.getElementById("seq-source").textContent,
      headers: [...document.querySelectorAll("#predict-table th")].map((cell) => cell.textContent),
      cells: [...document.querySelectorAll("#predict-table tbody tr")].map((row) => row.lastElementChild.textContent),
    }));
  };
  const ran = (files) =>
    view.evaluate(async (list) => {
      const printed = [];
      await new (Object.getPrototypeOf(async () => {}).constructor)("files", "print", "plot", "table", document.getElementById("chart-code").textContent)(list, (...a) => printed.push(a.join(" ")), { line() {}, scatter() {} }, () => {});
      return printed;
    }, files);
  const NEW = linesOf(beerGaps, (line) => line.includes(",test,"));
  const inRow = NEW.trim().split("\n").slice(1).map((line) => line.split(",").slice(3).filter((cell) => cell === "").length);
  const count = inRow.reduce((a, b) => a + b, 0);

  const [text, alarms] = await calibrated(view, saved, "gaps.json", asFile(beerGaps, "beer-gaps.csv"));
  const rmsecv = () => view.evaluate(() => globalThis.patworksMonitor.calibration?.rmsecv ?? null);
  check("the Monitoring view fills them again and gives the same numbers", [near([await rmsecv()], [FILLED[0]]), /Reproduces gaps\.json/.test(text), alarms], [true, true, []]);
  check("... and says so", text.includes("As in the analysis: 1128 points without a value (gaps) in 60 spectra are filled with a straight line between the neighbouring values of the same spectrum. ") || text);
  const filled = await chart(NEW, "new-gaps.csv");
  check("new spectra with gaps are filled in the same way: the predictions of the page", [near(filled.predictions, saved.results.testPredictions), filled.gaps.rows], [true, inRow]);
  check("... each marked, and all of them named", [filled.headers.at(-1), filled.cells, filled.text.includes(`${count} points without a value (gaps) in 20 of the 20 new spectra are filled with a straight line between the neighbouring values of the same spectrum, as in the calibration; the longest gap is 2 points (`)], ["Gaps", inRow.map((n) => `${n} gaps filled`), true]);
  check("... told before they are charted", filled.source.includes("Some spectra have points without a value (gaps): a model whose calibration had its gaps filled takes them.") || filled.source);
  const [download] = await Promise.all([view.waitForEvent("download"), view.click("#predict-download")]);
  const csv = readFileSync(await download.path(), "utf8").trim().split("\n").map((line) => line.split(","));
  check("... and in the file", [csv[0].at(-1), csv.slice(1).map((cells) => Number(cells.at(-1)))], ["gaps_filled", inRow]);
  const printed = await ran({ "beer-gaps.csv": beerGaps, "new-gaps.csv": NEW });
  check("... the code does the same", [printed[0], printed.find((line) => line.startsWith("RMSEP"))?.split(",")[0]], ["RMSECV 1.1780", "RMSEP 0.7556"]);
  // The same without its gaps: nothing to say.
  const complete = await chart(csvOf(beer.role("test"), "original extract (% Plato)"), "new.csv");
  check("new spectra without gaps have no such column and no such words", [complete.gaps, complete.headers.at(-1), /gaps\) in \d+ of the/.test(complete.text), /Some spectra have points/.test(complete.source)], [null, "Q", false, false]);
  // A long run, one that no new spectrum has, and one without any value.
  const cut = (csv_, change) => csv_.trim().split("\n").map((line, i) => (i ? change(line.split(","), i) : line.split(",")).join(",")).join("\n");
  const blank = (cells, from, to) => cells.map((cell, k) => (k >= from && k <= to ? "" : cell));
  const plainNew = csvOf(beer.role("test"), "original extract (% Plato)");
  const long = await chart(cut(plainNew, (cells) => blank(cells, 100, 110)), "long.csv");
  check("a long run without a value in any new spectrum: both said", [/A straight line may hide a peak there\. No new spectrum has a value at \d+(\.\d+)? to \d+(\.\d+)?: the model gets filled values only there\. /.test(long.text) || long.text, long.gaps.longest.points, long.gaps.nowhere.length], [true, 11, 1]);
  check("a spectrum without any value is refused by its name", (await chart(cut(plainNew, (cells, i) => (i === 3 ? blank(cells, 3, cells.length) : cells)), "empty.csv")).status, "NON_FINITE: T3 has no value in its spectrum where the model needs them.");

  // Beer's test set hidden: its spectra are known in a copy with gaps, or with the gaps of the calibration filled.
  await view.evaluate((record) => localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify(record)), { v: 4, schema: 5, name: "beer", generation: 0, version: 1, resetAt: null, audit: true, blind: true, revealed: false, blindGen: 1, exposures: [], curation: [] });
  for (const [what, spectra] of [["with gaps", NEW], ["without its gaps", plainNew], ["with a gap at the first point", cut(plainNew, (cells) => blank(cells, 3, 3))]]) check(`hidden test spectra in a copy ${what} are known, and their references stay hidden`, await chart(spectra, `copy ${what}.csv`).then(({ blind, studies }) => [blind, studies.includes("beer")]), [true, true]);
  await view.evaluate(() => localStorage.removeItem("patworks-online:beer:logs:v4"));

  // Changed since: refused, in the words of the page.
  for (const [what, more, wanted] of [
    ["with another count", { gaps: { ...saved.gaps, count: 1127 } }, "it was saved with 1127 points filled in 60 spectra, and this view has 1128 points filled in 60 spectra in beer-gaps.csv"],
    ["filled in another way", { gaps: { ...saved.gaps, filled: "spline" } }, "its gaps were filled in a way this view does not have (spline)"],
    ["that has them and does not require them", { requires: ["batches"], batches: { name: "b", whole: false, labels: {}, reason: "r" } }, "it carries filled gaps but does not list them among what it requires"],
  ]) check(`a file ${what} is refused there too`, (await calibrated(view, { ...saved, ...more }, `${what}.json`, asFile(beerGaps, "beer-gaps.csv")))[0], `Not fitted: ${what}.json: ${wanted}.`);

  // A recipe that fills them itself gets them, and those of the new spectra.
  const [ownText] = await calibrated(view, own, "own.json", asFile(beerGaps, "beer-gaps.csv"));
  check("a recipe whose first step fills them gets them as they are in the file", [near([await rmsecv()], [OWN[0]]), /Reproduces own\.json/.test(ownText), /are left as in the file: the first step of this model fills the gaps itself/.test(ownText)], [true, true, true]);
  const byModel = await chart(NEW, "new-gaps.csv");
  check("... and those of new spectra", [near(byModel.predictions, own.results.testPredictions), byModel.gaps.rows, /filled by the first step of the model, with what it learned from the calibration/.test(byModel.text)], [true, inRow, true]);
  check("... the code does the same", (await ran({ "beer-gaps.csv": beerGaps, "new-gaps.csv": NEW })).filter((line) => /^RMSE/.test(line)).map((line) => line.split(",")[0]), ["RMSECV 1.6644", "RMSEP 0.8075"]);

  // A model of complete spectra: refused, by their names.
  await view.selectOption("#cal-source", "beer");
  check("for a model whose calibration had no gaps filled, new spectra with gaps are refused", (await chart(NEW, "new-gaps.csv")).status, `NON_FINITE: new-gaps.csv has ${count} points without a value (gaps) in 20 spectra (T1, T2, T3, T4, T5, …). They are filled only for a model whose calibration had its gaps filled in the main page.`);
};

section("points left out at the ends of the axis, in the Monitoring view", async () => {
  const context = await newContext();
  const page = await go(context, "/?pre=snv&lv=4");
  const ends = csvOf(new pw.Dataset({ ...gapped, X: gapped.X.map((v, k) => (k % gapped.cols < 3 || k % gapped.cols >= gapped.cols - 2 ? NaN : v)) }), "original extract (% Plato)");
  await asked(page, asFile(ends, "ends.csv"));
  const saved = await save(page);
  check("(the file says so)", saved.gaps.ends, [3, 2]);
  const view = await watched(context);
  await view.goto(`${origin}/monitor.html`);
  await view.waitForFunction(() => globalThis.patworksMonitor);
  const [text] = await calibrated(view, saved, "ends.json", asFile(ends, "ends.csv"));
  check("the same points are left out", [/Reproduces ends\.json/.test(text), text.includes("The first 3 points and the last 2 points of the axis have no value in any spectrum and are left out.")], [true, true]);
  for (const [what, csv] of [["without them", ends], ["that have them", beerGaps]]) {
    await view.setInputFiles("#seq-files", asFile(linesOf(csv, (line) => line.includes(",test,")), "new.csv"));
    await view.waitForFunction(() => !document.body.dataset.busy);
    await view.click("#chart-run");
    await view.waitForFunction(() => !document.body.dataset.busy);
    const { predictions, gaps } = await view.evaluate(() => globalThis.patworksMonitor.chart ?? {});
    check(`new spectra ${what}: the predictions of the page`, [near(predictions ?? [], saved.results.testPredictions), gaps?.nowhere], [true, []]);
  }
  const printed = await view.evaluate(async (files) => {
    const lines = [];
    await new (Object.getPrototypeOf(async () => {}).constructor)("files", "print", "plot", "table", document.getElementById("chart-code").textContent)(files, (...a) => lines.push(a.join(" ")), { line() {}, scatter() {} }, () => {});
    return lines;
  }, { "ends.csv": ends, "new.csv": linesOf(beerGaps, (line) => line.includes(",test,")) });
  check("... and of the code", printed[0], `RMSECV ${saved.results.rmsecv.toFixed(4)}`);
  await context.close();
});

check("there is a section of that name", sections.some(([name]) => name.includes(only)));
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
earlier.close();
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("Files and gaps in the page: all checks passed.");
