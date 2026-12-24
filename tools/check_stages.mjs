#!/usr/bin/env node
// The page in stages (web/stages.css): one page or one stage of the work at a
// time, of the same cards. No button leads to the stages yet; the view and the
// stage are set by hand here.
//   - the wrappers and the names of the stages change nothing in one page:
//     every element with an id stands where it stands without them;
//   - every part of the page belongs to a stage, a new card too, and every
//     stage shows something, for beer, PLS-DA and spectra of one's own with
//     and without a test set;
//   - no text names a place that only one of the two views has;
//   - a page that another tab made out of date still reloads and saves;
//   - in one page, no result moves a control, whatever the page shows: test
//     results hidden or shown, an excluded sample, results of the checks,
//     classes (check_page_core tries more changes on the plain page).
//
//   NODE_PATH=$(npm root -g) node tools/check_stages.mjs [--browser=webkit] [--only=<words of a section>]
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser, servePage, web } from "./page_browser.mjs";
import { idle, openSpectra } from "./saved_analyses.mjs";
import { movedByResults } from "./presses.mjs";

const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice(7);
let failures = 0;
const check = (what, actual, wanted) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `\n       got ${JSON.stringify(actual)}\n    wanted ${JSON.stringify(wanted)}`}`);
};
const sections = [];
const section = (name, run) => sections.push([name, run]);
const { origin, close } = await servePage();
const browser = await launchBrowser();
const errors = [];

/** A page with its first model on screen and its worker running, in a browser storage of its own; `html`: what index.html is changed to. */
async function opened(query = "/", { width = 1024, height = 768, html = null } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, acceptDownloads: true, serviceWorkers: "block" });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  if (html) await page.route((url) => url.pathname === "/", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html(readFileSync(join(web, "index.html"), "utf8")) }));
  await page.goto(origin + query);
  await page.waitForFunction(() => globalThis.patworksPage?.engine().worker && globalThis.patworksPage.numbers(), null, { timeout: 60000 });
  await idle(page);
  return page;
}
const click = (page, id) => page.evaluate((name) => document.getElementById(name).click(), id);
const openPanels = (page) => page.evaluate(() => ["curation-form-panel", "diagnostics-panel", "checks-panel", "transfer-panel"].forEach((id) => (document.getElementById(id).open = true)));
const chosen = async (page, id, value) => {
  const drawn = await page.evaluate(() => globalThis.patworksPage.engine().drawn);
  await page.evaluate(([control, to]) => {
    const element = document.getElementById(control);
    element.value = to;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }, [id, value]);
  await page.waitForFunction((count) => globalThis.patworksPage.engine().drawn > count, drawn, { timeout: 60000 }).catch(() => {}); // (classes given to a PLS model fit nothing)
  await idle(page);
};
const asClasses = async (page) => {
  await page.evaluate(() => {
    const source = document.getElementById("class-source");
    source.value = "cut";
    source.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await idle(page);
  await chosen(page, "model", "plsda");
};

const STAGES = ["data", "explore", "splits", "preprocess", "select", "model", "compare", "validate", "predict", "transfer", "code"];

section("one page is as without the wrappers", async () => {
  /** index.html as it is without what the stages need. */
  const bare = (html) => {
    return html.replace(/ data-stages="[^"]*"/g, "").replace('<link rel="stylesheet" href="stages.css">', "").replace('<div class="side">', "").replace(/<\/div>\s*<div class="cards">/, "").replace(/<\/div>\s*<\/main>/, "</main>");
  };
  const places = async (html) => {
    const page = await opened("/?lv=4", { html });
    const out = {};
    const inside = await page.evaluate(() => [document.querySelectorAll(".side, .cards").length, document.querySelectorAll("[data-stages]").length]);
    await openPanels(page);
    await page.waitForFunction(() => /^Checks the model/.test(document.getElementById("checks-model").textContent) && /^Transfers the model/.test(document.getElementById("transfer-model").textContent), null, { timeout: 60000 });
    await page.waitForFunction(() => globalThis.patworksPage.diagnostics()?.fresh, null, { timeout: 60000 });
    // (Lines whose words are not the same in every run: how long it took.)
    await page.evaluate(() => (document.getElementById("engine").textContent = "x"));
    for (const width of [1366, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(150);
      out[width] = await page.evaluate(() => [...document.querySelectorAll("[id]")].map((element) => {
        const { left, top, width: across, height } = element.getBoundingClientRect();
        return [element.id, [left, top + scrollY, across, height].map((value) => Math.round(value * 100) / 100).join()];
      }));
    }
    await page.context().close();
    return { out, inside };
  };
  const [without, withThem] = [await places(bare), await places(null)];
  check("the page without the wrappers has none, and that with them two", [without.inside, withThem.inside[0], withThem.inside[1] > 40], [[0, 0], 2, true]);
  for (const [width, list] of Object.entries(withThem.out)) {
    const was = new Map(without.out[width]);
    check(`at ${width} px every element with an id stands where it stands without them, to 0.01 px`, [list.length === was.size, list.length > 300, list.filter(([id, at]) => was.get(id) !== at).slice(0, 5).map(([id, at]) => `${id}: ${at}, was ${was.get(id)}`)], [true, true, []]);
  }
});

section("every part is in a stage, and every stage shows something", async () => {
  /** What is on screen in one page and in no stage; the stages with nothing, and those with settings only. */
  const covered = (page) => page.evaluate((stages) => {
    const html = document.documentElement;
    const parts = [...document.querySelectorAll("header [id], footer, main [id], main :is(button, select, input, textarea, canvas, table, summary, h2, h3, label)")].filter((element) => !element.closest('[data-stages="none"]'));
    const seen = (element) => element.checkVisibility() && element.getClientRects().length > 0;
    const inOnePage = parts.filter(seen);
    const found = new Set();
    const empty = [];
    const settingsOnly = [];
    for (const stage of stages) {
      html.dataset.view = "stages";
      html.dataset.stage = stage;
      const now = parts.filter(seen);
      now.forEach((element) => found.add(element));
      const content = now.filter((element) => element.matches("main :is(button, select, input, textarea, canvas, table, summary)") && !element.closest("#storage-warning, #outdated, #split-banner, #batch-refusal"));
      if (!content.length) empty.push(stage);
      else if (!content.some((element) => element.closest(".cards"))) settingsOnly.push(stage);
    }
    delete html.dataset.view;
    delete html.dataset.stage;
    const name = (element) => element.id || `${element.localName} "${element.textContent.trim().slice(0, 30)}"`;
    return { missing: inOnePage.filter((element) => !found.has(element)).map(name), empty, settingsOnly };
  }, STAGES);
  // The card of "predict" (it leads to the Monitoring page) comes with the list of the stages. Splits' own cards open when they are asked for.
  const wanted = { missing: [], empty: ["predict"], settingsOnly: ["splits"] };

  let page = await opened("/?lv=4");
  await openPanels(page);
  await page.evaluate(() => ((document.getElementById("exclude-id").value = "C7"), document.getElementById("exclude-id-button").click()));
  await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length === 1 && !document.body.dataset.busy, null, { timeout: 30000 });
  check("beer: with an excluded sample and the panels open", await covered(page), wanted);
  await click(page, "split-toggle");
  await page.waitForFunction(() => !document.getElementById("split-card").hidden, null, { timeout: 30000 });
  check("beer: Calibration and test is in Splits", await covered(page), { ...wanted, settingsOnly: ["splits"] });
  // Each part that can come later has its stage too: a card, a group of settings or a panel without one would be in all of them, or be forgotten.
  check(
    "each card, group of settings and panel names its stages, by names that exist; only the messages name none",
    await page.evaluate((stages) => {
      const all = [...document.querySelectorAll("#app > :not(.side, .cards, #split-banner), .side > :not(#controls, #batch-refusal, #outdated, #storage-warning), #controls > *, .cards > :not(.grid, .tables), .grid > *, .tables > *, #checks-card .mcheck, footer")];
      const name = (element) => element.id || element.querySelector("[id]")?.id || element.localName;
      return [all.length > 35, all.filter((element) => !element.dataset.stages).map(name), [...document.querySelectorAll("[data-stages]")].filter((element) => !element.dataset.stages.split(" ").every((one) => stages.includes(one))).map(name)];
    }, [...STAGES, "none"]),
    [true, [], []],
  );
  await page.context().close();

  page = await opened("/?lv=4");
  await openPanels(page);
  await asClasses(page);
  check("beer as three classes, PLS-DA: no transfer, and in Compare only the number of components", await covered(page), { missing: [], empty: ["predict", "transfer"], settingsOnly: ["splits", "compare"] });
  await page.context().close();

  page = await opened();
  await openPanels(page);
  // (24 rows of two bands, one of them with the reference values: only what the page shows of them is looked at.)
  const rows = Array.from({ length: 24 }, (_, i) => [`S${i + 1}`, i % 4 === 3 ? "test" : "calibration", (5 + ((i * 7) % 11) / 2).toFixed(2)]);
  const csv = (withTest) => [["id", ...(withTest ? ["role"] : []), "protein", ...Array.from({ length: 60 }, (_, j) => 1100 + 10 * j)], ...rows.map(([id, role, y], i) => [id, ...(withTest ? [role] : []), y, ...Array.from({ length: 60 }, (_, j) => (0.3 + 0.02 * y * Math.exp(-(((j - 20) / 6) ** 2)) + 0.05 * ((i * 5) % 7) * Math.exp(-(((j - 42) / 9) ** 2)) + 0.001 * Math.sin(i * 13 + j * 3)).toFixed(5))])].map((cells) => cells.join(",")).join("\n");
  const open = (name, withTest) => openSpectra(page, { name, mimeType: "text/csv", buffer: Buffer.from(csv(withTest)) }, name);
  await open("with.csv", true);
  check("spectra of one's own with a test set", [await page.evaluate(() => Number.isFinite(globalThis.patworksPage.numbers().rmsep)), await covered(page)], [true, wanted]);
  await open("without.csv", false);
  check("spectra of one's own, no test set", [await page.evaluate(() => globalThis.patworksPage.numbers().rmsep), await covered(page)], [null, wanted]);
  await page.context().close();
});

section("no text names a place that only one view has", () => {
  // In a comment it is read by no one on the page.
  const files = ["index.html", ...readFileSync(join(web, "sw.js"), "utf8").match(/"[a-z-]+\.js"/g).map((name) => name.slice(1, -1)).filter((name) => !/worker|patworks|monitor/.test(name))];
  const place = /\b(settings?|controls?|warning|message|folds|exclusions|numbers?|plots?|cards?|steps|page)\b[^.;:"`<>]{0,24}\b(above|below)\b|\b(above|below) (this|the) (card|settings|plots?|page)\b|\bat the (top|bottom) of the page\b/gi;
  // Said of what is in the same card, or is no place.
  const same = [/^(the (table|code|result)|numbers) below/i];
  const found = files.flatMap((name) => {
    const text = readFileSync(join(web, name), "utf8").replace(/<!--[^]*?-->/g, "").replace(/\/\*[^]*?\*\//g, "").replace(/(^|\s)\/\/ .*$/gm, "");
    return [...text.matchAll(place)].map((match) => match[0]).filter((words) => !same.some((one) => one.test(words))).map((words) => `${name}: ${words}`);
  });
  check(`the texts of index.html and ${files.length - 1} modules`, [files.length > 30, found], [true, []]);
});

section("a page made out of date by another tab", async () => {
  const page = await opened("/?lv=4&blind=1");
  const other = await page.context().newPage();
  await other.goto(`${origin}/sw.js`);
  const schema = Number(/RECORD_SCHEMA = (\d+);/.exec(readFileSync(join(web, "records.js"), "utf8"))[1]) + 1;
  await other.evaluate((next) => new BroadcastChannel("patworks-online").postMessage({ type: "build", schema: next }), schema);
  await page.locator("#outdated").waitFor({ timeout: 10000 });
  const stopped = () => page.evaluate(() => Object.fromEntries(["outdated-reload", "analysis-save", "controls", "exclude-id-button", "selection-clear", "blind", "chart-spectra", "checks-panel", "script-run", "code-panel", "split-toggle", "spectra-open", "analysis-open"].map((id) => [id, Boolean(document.getElementById(id).closest("[inert]"))])));
  const free = await stopped();
  check("everything is stopped but Reload and Save analysis", Object.keys(free).filter((id) => !free[id]), ["outdated-reload", "analysis-save"]);
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 10000 }), page.tap("#analysis-save")]);
  await Promise.all([page.waitForEvent("load", { timeout: 30000 }), page.tap("#outdated-reload")]);
  await page.waitForFunction(() => globalThis.patworksPage?.numbers(), null, { timeout: 60000 });
  check("a tap on each is its click: the file is saved, and the page is loaded again", [/\.json$/.test(download.suggestedFilename()), await page.isVisible("#outdated")], [true, false]);
  await page.context().close();
});

section("no result moves a control", async () => {
  const changes = [["pre-filter", "sg1"], ["lv", "1"], ["model", "pcr"], ["cv-method", "loo"], ["lv", "vandervoet"], ["pre-filter", "none"], ["model", "pls"], ["lv", "auto"]];
  const forClasses = [["pre-filter", "sg1"], ["lv", "1"], ["cv-method", "loo"], ["lv", "10"], ["pre-filter", "none"], ["lv", "auto"]];
  const run = async (page, id) => {
    await click(page, `${id}-run`);
    await page.waitForFunction((name) => !document.getElementById(`${name}-result`).hidden && document.getElementById(`${name}-stop`).disabled, id, { timeout: 60000 });
  };
  const cases = [
    ["test results hidden", "/?blind=1", async () => {}, changes],
    ["a sample excluded, seen as modelled", "/", async (page) => {
      await page.evaluate(() => (document.getElementById("view-model").click(), (document.getElementById("exclude-id").value = "C7"), document.getElementById("exclude-id-button").click()));
      await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length === 1, null, { timeout: 30000 });
    }, changes],
    ["the results of three checks on screen", "/", async (page) => {
      for (const id of ["perm", "ipls", "grid"]) await run(page, id);
    }, changes],
    ["classes (PLS-DA)", "/", asClasses, forClasses],
  ];
  for (const [name, query, prepare, list] of cases) {
    const page = await opened(query);
    await page.evaluate(() => ["curation-form-panel", "checks-panel", "transfer-panel"].forEach((id) => (document.getElementById(id).open = true)));
    await page.waitForFunction(() => /^Checks the model/.test(document.getElementById("checks-model").textContent) && /^Transfers the model/.test(document.getElementById("transfer-model").textContent), null, { timeout: 60000 });
    await prepare(page);
    await idle(page);
    const moved = await movedByResults(page, { changes: list, widths: name.startsWith("classes") ? [375, 768, 1024] : [768, 1024], wide: [1024] }); // (the long text of the classes wraps where the page is narrow)
    check(`${name}: ${list.length} changes, at 768 x 1024 and 1024 x 768, also with wider letters`, [moved.length, moved.slice(0, 5)], [0, []]);
    await page.context().close();
  }
});

const asked = sections.filter(([name]) => !only || name.includes(only));
if (!asked.length) throw new Error(`no section has "${only}" in its name`);
for (const [name, run] of asked) {
  console.log(`\n${name}`);
  await run();
}
console.log("");
check("no page logged an error", errors, []);
await browser.close();
close();
if (failures) {
  console.error(`${failures} check(s) failed.`);
  process.exit(1);
}
console.log("The page in stages: all checks passed.");
