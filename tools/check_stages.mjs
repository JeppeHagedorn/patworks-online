#!/usr/bin/env node
// The page in stages (web/stages.js, stages.css): one page or one stage of the
// work at a time, of the same cards. Stages and One page in the header switch,
// and so does the address (#stage=model, ?view=stages, ?view=page).
//   - the wrappers and the names of the stages change nothing in one page:
//     every element with an id stands where it stands without them;
//   - every part of the page belongs to a stage, a new card too, and every
//     stage shows something, for beer, PLS-DA and spectra of one's own with
//     and without a test set;
//   - the address decides what is on screen: links, Back, Forward, a reload;
//     and a stage changes under no finger, nor loses a value typed in; the two
//     buttons lose nothing, and the view chosen last is the one a new page has;
//   - in every stage nothing scrolls sideways, and what a finger can press is
//     44 px high; a plot drawn while hidden is as if it had been on screen;
//   - no text names a place that only one of the two views has;
//   - a page that another tab made out of date still reloads and saves;
//   - no result moves a control, in one page or in any stage, whatever the page
//     shows: test results hidden or shown, an excluded sample, results of the
//     checks, classes (check_page_core tries more changes on the plain page).
// The core of the page (numbers, logs, blind mode, files) is checked in stages
// by check_page_core.mjs --view=stages.
//
//   NODE_PATH=$(npm root -g) node tools/check_stages.mjs [--browser=webkit] [--font="DejaVu Sans"] [--only=<words of a section>]
//
// Exits non-zero on any failure.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answers, launchBrowser, leftLoaded, loadedAll, root, servePage, web } from "./page_browser.mjs";
import { applySplitCard, idle, openSpectra } from "./saved_analyses.mjs";
import { placeOf } from "../web/page-state.js";
import { CHANGES, movedByResults, pressWhile, underHeader, WIDE_LETTERS } from "./presses.mjs";
import { STAGES as LISTED, emptyStages, listName, spokenStatus, stageOf, stageStatus } from "../web/stages.js";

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

/** In the page: what stands under the header hears of its height 150 ms late, as on a busy machine. */
const lateHeader = () => {
  const Observer = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class extends Observer {
    constructor(tell) {
      super((entries, observer) => (entries[0].target.matches(".masthead") ? setTimeout(() => tell(entries, observer), 150) : tell(entries, observer)));
    }
  };
};
/** In the page: with holdChecks(true), what the workers of Model checks and Calibration transfer say waits until holdChecks(false). */
const heldChecks = () => {
  const Own = globalThis.Worker;
  let holding = false;
  const waiting = [];
  globalThis.Worker = class extends Own {
    constructor(url, options) {
      super(url, options);
      if (!/(model-checks|transfer)-worker\.js/.test(url)) return;
      this.addEventListener("message", (event) => {
        if (!holding) return;
        event.stopImmediatePropagation();
        waiting.push(() => this.dispatchEvent(new MessageEvent("message", { data: event.data })));
      });
    }
  };
  globalThis.holdChecks = (on) => {
    holding = on;
    if (!on) for (const say of waiting.splice(0)) say();
  };
};
/** A page with its first model on screen and its worker running, in a browser storage of its own; `html`: what index.html is changed to; `late`: see lateHeader; `held`: see heldChecks. */
async function opened(query = "/", { width = 1024, height = 768, html = null, late = false, held = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, acceptDownloads: true, serviceWorkers: "block" });
  const page = leftLoaded(await context.newPage());
  if (late) await page.addInitScript(lateHeader);
  if (held) await page.addInitScript(heldChecks);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  if (html) await page.route((url) => url.pathname === "/", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html(readFileSync(join(web, "index.html"), "utf8")) }));
  await page.goto(origin + query);
  await page.waitForFunction(() => globalThis.patworksPage?.engine().worker && globalThis.patworksPage.numbers(), null, { timeout: 60000 });
  await idle(page);
  return page;
}
const loadedPage = (page) => page.waitForFunction(() => globalThis.patworksPage?.numbers() && !document.body.dataset.busy, null, { timeout: 60000 });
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
  if (await page.evaluate(() => globalThis.patworksPage.state().model !== "plsda")) await chosen(page, "model", "plsda");
};

const STAGES = LISTED.map((stage) => stage.id);
/** The page at a stage, with the list of the stages drawn; `size`: { width, height }. */
const openedAt = async (stage, size = {}, query = "/?lv=4") => {
  const page = await opened(`${query}#stage=${stage}`, size);
  await page.locator("#stage-nav").waitFor({ timeout: 30000 });
  return page;
};
/** What the page says of where it is: the view, the stage, the title, the link marked in the list, the address. */
const where = (page) => page.evaluate(() => [document.documentElement.dataset.view ?? "page", document.documentElement.dataset.stage ?? null, document.getElementById("stage-title")?.checkVisibility() ? document.getElementById("stage-title").textContent : null, [...document.querySelectorAll('#stage-nav li a[aria-current], #open-code[aria-current]')].map((link) => link.getAttribute("href")).join(), location.search + location.hash]);
const at = (page, stage) => page.waitForFunction((id) => (document.documentElement.dataset.stage ?? null) === id, stage, { timeout: 10000 });
const SIZES = [{ width: 1024, height: 768 }, { width: 768, height: 1024 }];

section("one page is as without the wrappers", async () => {
  /** index.html as it is without what the stages need (what only they have is hidden by its attribute, not by stages.css). */
  const bare = (html) => {
    return html.replace(/only-stages"/g, 'only-stages" hidden').replace(/ data-(stages|first)="[^"]*"/g, "").replace('<link rel="stylesheet" href="stages.css">', "").replace('<div class="side">', "").replace(/<\/div>\s*<div class="cards">/, "").replace(/<\/div>\s*<\/main>/, "</main>");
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
    const parts = [...document.querySelectorAll("header [id], footer, main [id], main :is(button, select, input, textarea, canvas, table, summary, h2, h3, label)")].filter((element) => !element.closest('[data-stages="none"]'))
      // stages.js, which is not running here, puts these lines at the end of Data ("the address decides" looks at that); and a stage has no second title over the panel it is for.
      .filter((element) => !element.closest("#lede, #engine, #offline-status, .checks-card > details > summary"));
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
  // (Splits' own cards open when it comes on screen.)
  const wanted = { missing: [], empty: [], settingsOnly: ["splits"] };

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
      const all = [...document.querySelectorAll("#app > :not(.side, .cards, #split-banner), .side > :not(#controls, #batch-refusal, #outdated, #storage-warning), #controls > *, .cards > :not(.grid, .tables), #stage-about, .grid > *, .tables > *, #checks-card .mcheck, footer")];
      const name = (element) => element.id || element.querySelector("[id]")?.id || element.localName;
      return [all.length > 35, all.filter((element) => !element.dataset.stages).map(name), [...document.querySelectorAll("[data-stages]")].filter((element) => !element.dataset.stages.split(" ").every((one) => stages.includes(one))).map(name)];
    }, [...STAGES, "none"]),
    [true, [], []],
  );
  await page.context().close();

  page = await opened("/?lv=4");
  await openPanels(page);
  await asClasses(page);
  check("beer as three classes, PLS-DA: no transfer, and in Compare only the number of components; so both leave the list", [await covered(page), emptyStages({ classes: true })], [{ missing: [], empty: ["transfer"], settingsOnly: ["splits", "compare"] }, ["compare", "transfer"]]);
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

section("the address decides", async () => {
  const boot = readFileSync(join(web, "boot.js"), "utf8").match(/var known = \/\^\(([a-z|]+)\)\$\//)[1].split("|");
  const css = readFileSync(join(web, "stages.css"), "utf8");
  check("boot.js and the rules of stages.css know the stages of stages.js", [boot, STAGES.filter((id) => !css.includes(`[data-stage="${id}"] [data-stages]:not([data-stages~="${id}"])`))], [STAGES, []]);
  check("an address and its stage", ["#stage=model", "#stage=nonsense", "#stage=", "", "#data"].map(stageOf), ["model", "data", "data", null, null]);
  const page = await opened("/?lv=4&view=stages");
  await page.locator("#stage-nav").waitFor({ timeout: 30000 });
  check("?view=stages opens Data, and the address says so", await where(page), ["stages", "data", "Data", "#stage=data", "?lv=4#stage=data"]);
  const names = await page.evaluate(() => [document.getElementById("stage-nav").getAttribute("aria-label"), [...document.querySelectorAll("#stage-nav li b")].map((name) => name.textContent)]);
  check("a list of links named Stages, numbered but for Transfer", names, ["Stages", ["1 Data", "2 Explore", "3 Splits", "4 Preprocess", "5 Select", "6 Model", "7 Compare", "8 Validate", "9 Predict", "Transfer"]]);
  await page.evaluate(() => scrollTo(0, 60));
  await page.waitForTimeout(100);
  await page.tap('#stage-nav li a[href="#stage=model"]');
  await at(page, "model");
  check("a tap on 6 Model: its title has the keyboard, and it begins at the top", [await where(page), await page.evaluate(() => [document.activeElement.id, scrollY])], [["stages", "model", "Model", "#stage=model", "?lv=4#stage=model"], ["stage-title", 0]]);
  await page.evaluate(() => scrollTo(0, 700));
  await page.waitForTimeout(100);
  await page.focus('#stage-nav li a[href="#stage=validate"]');
  await page.keyboard.press("Enter");
  await at(page, "validate");
  await page.goBack();
  await at(page, "model");
  await page.waitForTimeout(100);
  check("Enter on 8 Validate, then Back: Model, where it was scrolled to", [(await where(page))[1], await page.evaluate(() => scrollY)], ["model", 700]);
  await page.goBack();
  await at(page, "data");
  await page.waitForTimeout(100);
  check("Back again: Data, where it was scrolled to", [(await where(page))[1], await page.evaluate(() => scrollY)], ["data", 60]);
  await page.goForward();
  await at(page, "model");
  const loaded = () => page.waitForFunction(() => globalThis.patworksPage?.numbers() && !document.body.dataset.busy && document.getElementById("stage-nav"), null, { timeout: 60000 });
  await page.reload();
  await loaded();
  check("Forward, and a reload: Model", await where(page), ["stages", "model", "Model", "#stage=model", "?lv=4#stage=model"]);
  await page.tap("#open-code");
  await at(page, "code");
  check("Code is a stage of its own, marked on its button", (await where(page)).slice(1, 4), ["code", "Code", "#stage=code"]);
  await page.goto(`${origin}/?lv=4#stage=nonsense`);
  await at(page, "data");
  check("a name that is none shows Data", (await where(page)).slice(0, 4), ["stages", "data", "Data", "#stage=data"]);

  const broken = [];
  for (const stage of STAGES) {
    await page.goto(`${origin}/?lv=${5 + STAGES.indexOf(stage)}#stage=${stage}`); // (another address each time: a new page)
    await loaded();
    await page.waitForTimeout(300);
    const seen = await page.evaluate(() => [document.documentElement.dataset.stage, [...document.querySelectorAll(":is(.cards, #split-card) :is(button, canvas)")].filter((element) => element.checkVisibility() && element.offsetHeight > 20).length, document.getElementById("split-title").checkVisibility(), document.getElementById("error").hidden]);
    if (JSON.stringify([seen[0], seen[1] > 0, seen[2], seen[3]]) !== JSON.stringify([stage, true, stage === "splits", true])) broken.push([stage, seen]);
  }
  check("each stage, opened by its address, has its cards", broken, []);

  // Upright, a group leads to the stage of it that was on screen last, and says that it is the one listed.
  await page.goto(`${origin}/?lv=4#stage=model`);
  await loaded();
  await page.setViewportSize(SIZES[1]);
  const tabs = () => page.evaluate(() => [...document.querySelectorAll("#stage-nav .stage-groups a")].map((tab) => `${tab.textContent} ${tab.getAttribute("href").slice(7)}${tab.getAttribute("aria-current") === "true" ? ", current" : ""}`));
  const before = await tabs();
  await page.tap("#stage-nav .stage-groups a >> text=Data");
  await at(page, "data");
  const there = await tabs();
  await page.tap("#stage-nav .stage-groups a >> text=Build");
  await at(page, "model");
  check("upright: from Model to Data and back by the groups is Model again; the group listed is marked, not by colour alone", [before, there, (await where(page))[1]], [["Data data", "Build model, current", "Judge validate", "Use predict", "Studies transfer"], ["Data data, current", "Build model", "Judge validate", "Use predict", "Studies transfer"], "model"]);
  await page.setViewportSize(SIZES[0]);

  // The border between the two views: Back over it, and a reload on either side.
  await page.goto(`${origin}/?lv=5`);
  await page.reload(); // (from #stage=…)
  await loadedPage(page);
  const plain = await page.evaluate(() => ({ lines: [...document.querySelectorAll(".masthead p")].map((line) => line.id), panels: [...document.querySelectorAll("details[open]")].map((panel) => panel.id), split: document.getElementById("split-card").hidden, list: Boolean(document.getElementById("stage-nav")) }));
  check("an address without a stage is the page as one, and the list is not even loaded", [await where(page), plain.list], [["page", null, null, "", "?lv=5"], false]);
  await page.evaluate(() => scrollTo(0, 900));
  await page.waitForTimeout(100);
  for (const id of ["splits", "select", "transfer", "code"]) {
    await page.evaluate((stage) => (location.hash = `stage=${stage}`), id);
    await at(page, id);
  }
  const during = await page.evaluate(() => [["checks-panel", "transfer-panel", "code-panel"].map((id) => document.getElementById(id).open), document.getElementById("split-card").hidden, [...document.querySelectorAll("#stage-about p")].map((line) => line.id)]);
  check("from there to four stages: each opened what it is for, and the header's lines are at the end of Data", during, [[true, true, true], false, ["lede", "engine", "offline-status"]]);
  await page.evaluate(() => history.go(-4));
  await at(page, null);
  await page.waitForTimeout(200);
  const back = await page.evaluate(() => ({ lines: [...document.querySelectorAll(".masthead p")].map((line) => line.id), panels: [...document.querySelectorAll("details[open]")].map((panel) => panel.id), split: document.getElementById("split-card").hidden, scrolled: scrollY, stages: ["stage-nav", "stage-head", "stage-about"].map((id) => getComputedStyle(document.getElementById(id)).display).join() }));
  check("Back over all of them: one page as it was, with the same panels open and as far down", back, { lines: plain.lines, panels: plain.panels, split: plain.split, scrolled: 900, stages: "none,none,none" });
  await page.context().close();
});

section("a locked model, Back and a reload", async () => {
  const page = await openedAt("data");
  const shown = () => page.evaluate(() => [location.search + location.hash, globalThis.patworksPage.numbers().lv ?? document.getElementById("tile-lv").textContent, document.getElementById("tile-rmsep").textContent]);
  await page.evaluate(() => (location.hash = "stage=validate"));
  await at(page, "validate");
  await page.tap("#blind");
  await page.evaluate(() => (location.hash = "stage=model"));
  await at(page, "model");
  await chosen(page, "lv", "6");
  await page.tap("#bar-lock");
  await at(page, "validate");
  await page.tap("#reveal");
  await page.waitForFunction(() => !location.search, null, { timeout: 10000 });
  const locked = await shown();
  const steps = [];
  for (const [go, stage] of [["goBack", "model"], ["goBack", "validate"], ["goForward", "model"], ["goForward", "validate"]]) {
    await page[go]();
    await at(page, stage);
    steps.push(await page.evaluate(() => location.search));
  }
  check("once a model is locked no step before it names the settings of before", [Number(locked[2]) > 0, steps], [true, ["", "", "", ""]]);
  await page.goBack();
  await at(page, "model");
  await page.reload();
  await loadedPage(page);
  await idle(page);
  await page.locator("#stage-nav").waitFor({ timeout: 30000 });
  check("... so Back and a reload open the locked model, with its test results", await shown(), ["#stage=model", ...locked.slice(1)]);
  await page.goBack(); // (a step that this document has not seen since the lock)
  await at(page, "validate");
  await page.goBack();
  await at(page, "data");
  check("... also a step first gone back to after the reload", await shown(), ["#stage=data", ...locked.slice(1)]);
  await page.context().close();
});

section("a stage opened by its address works", async () => {
  // The stage opens its panel while the page still reads its data, before app.js listens for that.
  const context = await browser.newContext({ viewport: SIZES[0], hasTouch: true, serviceWorkers: "block" });
  for (const [stage, press, came] of [
    ["select", "ipls-run", () => !document.getElementById("ipls-result").hidden],
    ["compare", "grid-run", () => !document.getElementById("grid-stop").disabled || !document.getElementById("grid-result").hidden],
    ["validate", "perm-run", () => !document.getElementById("perm-stop").disabled || !document.getElementById("perm-result").hidden],
    ["transfer", "transfer-example", () => !document.getElementById("transfer-run").disabled],
  ]) {
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/data/beer.json", async (route) => {
      await page.locator("#stage-nav").waitFor({ timeout: 30000 });
      await page.waitForTimeout(300);
      await route.continue();
    });
    await page.goto(`${origin}/?lv=4#stage=${stage}`);
    await loadedPage(page);
    const pressed = await page.tap(`#${press}`, { timeout: 15000 }).then(() => page.waitForFunction(came, null, { timeout: 15000 })).then(() => "works", () => "nothing came");
    check(`${stage}, opened by its address: a tap on ${press}`, pressed, "works");
    await page.close();
  }
  await context.close();
});

section("the two buttons, and the view that is remembered", async () => {
  const page = await opened("/?lv=4");
  const drawn = () => page.evaluate(() => globalThis.patworksPage.engine().drawn);
  const focused = () => page.evaluate(() => document.activeElement.id);
  const remembered = () => page.evaluate(() => localStorage.getItem("patworks-online:view:v1"));
  /** The view of a page newly opened at an address, in the same browser; and that nothing else was on screen before (what was set when the document was read, before any module ran). */
  const fresh = async (address) => {
    const next = await page.context().newPage();
    await next.addInitScript(() => document.addEventListener("DOMContentLoaded", () => (globalThis.atFirst = document.documentElement.dataset.view ?? "page")));
    await next.goto(origin + address);
    await loadedPage(next);
    if (await next.evaluate(() => document.documentElement.dataset.view === "stages")) await next.locator("#stage-nav").waitFor({ timeout: 30000 });
    const [view, stage, , , at] = await where(next);
    const first = await next.evaluate(() => globalThis.atFirst);
    await next.close();
    return [first, view, stage, at];
  };
  for (const { width, height } of SIZES) {
    await page.setViewportSize({ width, height });
    const button = await page.evaluate(() => { const box = document.getElementById("view-stages").getBoundingClientRect(); return [box.height, box.right <= innerWidth && box.bottom < innerHeight, document.getElementById("view-page").checkVisibility()]; });
    check(`${width} x ${height}: Stages is in the header of the page as one, 44 px high`, button, [44, true, false]);
  }
  check("nothing chosen yet: a page opens as one", [await remembered(), await fresh("/")], [null, ["page", "page", null, ""]]);
  await page.evaluate(() => scrollTo(0, 40));
  await page.waitForTimeout(100);
  const fits = await drawn();
  await page.tap("#view-stages");
  await at(page, "data");
  check("a tap on Stages: Data, its title has the keyboard", [await where(page), await focused(), await page.evaluate(() => [document.getElementById("view-page").checkVisibility(), document.getElementById("view-stages").checkVisibility()])], [["stages", "data", "Data", "#stage=data", "?lv=4#stage=data"], "stage-title", [true, false]]);
  await page.evaluate(() => (location.hash = "stage=model"));
  await at(page, "model");
  await page.tap("#view-page");
  await at(page, null);
  check("a tap on One page in Model: one page, as far down as it was, the keyboard on Stages, no stage in the address", [(await where(page)).filter((_, k) => k !== 3), await focused(), await page.evaluate(() => scrollY)], [["page", null, null, "?lv=4"], "view-stages", 40]);
  check("... nothing was fitted again for it", await drawn(), fits);
  await page.reload();
  await loadedPage(page);
  check("... a reload stays there, and so does a page newly opened", [(await where(page)).slice(0, 2), await remembered(), await fresh("/")], [["page", null], "page", ["page", "page", null, ""]]);
  await page.goBack();
  await page.locator("#stage-nav").waitFor({ timeout: 30000 });
  check("... and Back from there is the stage", (await where(page)).slice(0, 2), ["stages", "model"]);
  await page.goForward();
  await at(page, null);
  await page.tap("#view-stages");
  await at(page, "model");
  check("Stages again: the stage that was on screen last", (await where(page))[4], "?lv=4#stage=model");
  check("a page newly opened is now in stages, from the start, and its address says so", [await remembered(), await fresh("/"), await fresh("/?lv=5")], ["stages", ["stages", "stages", "data", "#stage=data"], ["stages", "stages", "data", "?lv=5#stage=data"]]);
  check("?view=page is one page for that visit; a stage in the address decides whatever is asked or remembered", [await fresh("/?view=page"), await fresh("/?view=page#stage=select"), await remembered()], [["page", "page", null, "?view=page"], ["stages", "stages", "select", "?view=page#stage=select"], "stages"]);
  const monitoring = await page.context().newPage();
  await monitoring.goto(`${origin}/monitor.html`);
  await monitoring.waitForFunction(() => globalThis.patworksMonitor, null, { timeout: 60000 });
  check("... and the Monitoring page has nothing of it", await monitoring.evaluate(() => [location.pathname + location.search + location.hash, document.documentElement.dataset.view ?? null]), ["/monitor.html", null]);
  await monitoring.close();
  await page.goBack();
  await at(page, null);
  await page.reload();
  await loadedPage(page);
  check("Back to the page as one, then a reload: it stays, though stages are remembered", [(await where(page)).slice(0, 2), await remembered()], [["page", null], "stages"]);
  await page.evaluate(() => localStorage.setItem("patworks-online:view:v1", "page"));
  check("?view=stages is for that visit too", [await fresh("/?view=stages"), await remembered(), await fresh("/")], [["stages", "stages", "data", "#stage=data"], "page", ["page", "page", null, ""]]);
  await page.context().close();

  // A study of one's own goes from view to view; and storage that takes nothing changes only what is remembered.
  const own = await opened("/");
  await own.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function setItem(key, value) {
      if (/:view:/.test(key)) throw new DOMException("full", "QuotaExceededError");
      return set.call(this, key, value);
    };
  });
  const csv = [["id", "protein", ...Array.from({ length: 40 }, (_, j) => 1100 + 10 * j)], ...Array.from({ length: 16 }, (_, i) => [`S${i + 1}`, 5 + ((i * 7) % 11) / 2, ...Array.from({ length: 40 }, (_, j) => (0.3 + 0.01 * ((i * 7) % 11) * Math.exp(-(((j - 20) / 6) ** 2)) + 0.05 * ((i * 5) % 7) * Math.exp(-(((j - 32) / 5) ** 2)) + 0.001 * Math.sin(i * 13 + j * 3)).toFixed(5))])].map((row) => row.join(",")).join("\n");
  await openSpectra(own, { name: "own.csv", mimeType: "text/csv", buffer: Buffer.from(csv) }, "own.csv");
  const said = await own.textContent("#file-status");
  const seen = [];
  for (const [button, stage] of [["#view-stages", "data"], ["#view-page", null], ["#view-stages", "data"]]) {
    await own.tap(button);
    await at(own, stage);
    seen.push(await own.evaluate(() => globalThis.patworksPage.numbers().ids.length));
  }
  check("spectra of one's own stay open from view to view; a full storage is not reported, and only the choice is not kept", [seen, await own.evaluate(() => localStorage.getItem("patworks-online:view:v1")), (await own.textContent("#file-status")) === said], [[16, 16, 16], null, true]);
  await own.context().close();
});

section("on paper", async () => {
  const page = await openedAt("validate", {}, "/?lv=4&blind=1");
  await page.emulateMedia({ media: "print" });
  const print = () => page.evaluate(() => {
    const seen = (id) => document.getElementById(id).checkVisibility();
    const [main, bar] = [document.querySelector("main"), document.getElementById("model-bar")].map((element) => element.getBoundingClientRect());
    return [["stage-title", "chart-predicted", "model-bar", "stage-nav", "bar-lock", "analysis-save", "chart-spectra"].map(seen), getComputedStyle(document.getElementById("model-bar")).position, bar.top >= document.getElementById("stage-head").getBoundingClientRect().bottom && bar.bottom <= main.top, document.getElementById("tile-rmsep").textContent, [...document.querySelectorAll(".bar-value")].at(-1).textContent];
  });
  check("a stage on paper: its title, the model on screen (at the end it could stand alone on a page), the cards; no list, no buttons of the header, no other stage; what is hidden stays hidden", await print(), [[true, true, true, false, false, false, false], "static", true, "hidden", "hidden"]);
  await page.evaluate(() => document.getElementById("stage-title").focus()); // (as on arrival)
  check("... and the title, which has the keyboard, without a frame", await page.evaluate(() => [document.activeElement.id, getComputedStyle(document.activeElement).outlineStyle]), ["stage-title", "none"]);
  await page.context().close();
});

section("a stage changes under no finger", async () => {
  const page = await openedAt("select");
  await page.evaluate(() => (location.hash = "stage=preprocess"));
  await at(page, "preprocess");
  let held = null;
  const [still, , click] = await pressWhile(page, "#preset-full", async () => {
    await page.evaluate(() => history.back());
    await page.waitForTimeout(300);
    held = await page.evaluate(() => [location.hash, document.documentElement.dataset.stage]);
  }, { how: "touch" });
  await at(page, "select");
  check("Back while a button is pressed: the stage stays until the press has its click", [still, held, click !== null, (await where(page))[1]], [true, ["#stage=select", "preprocess"], true, "select"]);
  // A value typed in counts, though its field is left by a tap on a stage.
  await page.tap("#window-from");
  await page.evaluate(() => document.getElementById("window-from").select());
  await page.keyboard.type("1100");
  await page.tap('#stage-nav li a[href="#stage=model"]');
  await at(page, "model");
  await idle(page);
  check("a window typed in, then a tap on Model: the model has it", await page.evaluate(() => globalThis.patworksPage.state().from), 1100);
  // Classes: Compare and Transfer have nothing to show, and leave the list.
  await page.evaluate(() => (location.hash = "stage=compare"));
  await at(page, "compare");
  const listed = () => page.evaluate(() => [...document.querySelectorAll("#stage-nav li:not([hidden]) a")].map((link) => link.getAttribute("href").slice(7)));
  const steps = await page.evaluate(() => history.length);
  await asClasses(page);
  await at(page, "model");
  check("PLS-DA, chosen in Compare: that stage has nothing to show, so Model is on screen, without another step for Back", [await listed(), await page.evaluate(() => [location.hash, history.length])], [STAGES.filter((id) => !["compare", "transfer", "code"].includes(id)), ["#stage=model", steps]]);
  await chosen(page, "model", "pls");
  check("PLS again: all are listed", (await listed()).length, STAGES.length - 1);
  await page.context().close();
});

section("a study of one's own, and stage 9", async () => {
  const page = await openedAt("data");
  const csv = [["id", "protein", ...Array.from({ length: 40 }, (_, j) => 1100 + 10 * j)], ...Array.from({ length: 16 }, (_, i) => [`S${i + 1}`, 5 + ((i * 7) % 11) / 2, ...Array.from({ length: 40 }, (_, j) => (0.3 + 0.01 * ((i * 7) % 11) * Math.exp(-(((j - 20) / 6) ** 2)) + 0.05 * ((i * 5) % 7) * Math.exp(-(((j - 32) / 5) ** 2)) + 0.001 * Math.sin(i * 13 + j * 3)).toFixed(5))])].map((row) => row.join(",")).join("\n");
  await openSpectra(page, { name: "own.csv", mimeType: "text/csv", buffer: Buffer.from(csv) }, "own.csv");
  await page.tap('#stage-nav li a[href="#stage=predict"]');
  await at(page, "predict");
  const card = await page.evaluate(() => [document.getElementById("predict-card").checkVisibility(), document.getElementById("predict-open").getAttribute("href")]);
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 10000 }), page.tap("#predict-save")]);
  await page.goBack();
  await at(page, "data");
  check("9 leaves nothing: its card saves the analysis and has the link; Back is Data, with the study", [card, /own.*\.json$/.test(download.suggestedFilename()), await page.evaluate(() => globalThis.patworksPage.numbers().ids.length)], [[true, "monitor.html"], true, 16]);
  await page.context().close();
});

section("what the list says of each stage", async () => {
  // One case per cell of the table in the design: a study as it opens, and what one fact changes.
  const facts = { spectra: 60, excluded: 0, notFitted: false, model: "PLS, 7 LV", design: "5 venetian blinds", chain: "SNV", window: "", intervals: "", comparison: "", transfer: "", splitWaits: false, test: "shown", lock: "" };
  const says = (change = {}) => Object.fromEntries(Object.entries(stageStatus({ ...facts, ...change })).map(([id, { state, text }]) => [id, `${state}: ${text}`]));
  const usual = says();
  check("a study as it opens", usual, {
    data: "done: 60 spectra", explore: "none: Optional", splits: "done: 5 venetian blinds", preprocess: "done: SNV", select: "skipped: All variables", model: "done: PLS, 7 LV",
    compare: "none: Optional", validate: "none: Not locked", predict: "none: On its own page", transfer: "none: Optional",
  });
  check("the list has a word on each", Object.keys(usual), STAGES.filter((id) => id !== "code"));
  const changed = (change) => Object.entries(says(change)).filter(([id, text]) => usual[id] !== text).map(([id, text]) => `${id} ${text}`);
  const cases = [
    [{ excluded: 2 }, ["data done: 60 spectra, 2 out"]],
    [{ spectra: 0, model: "", test: "none" }, ["data none: ", "splits none: ", "preprocess none: ", "model none: ", "validate none: No test set"]],
    [{ notFitted: true }, ["splits old: Not fitted", "preprocess old: Not fitted", "model old: Not fitted"]],
    [{ notFitted: true, model: "" }, ["splits old: Not fitted", "preprocess old: Not fitted", "model old: Not fitted"]],
    [{ splitWaits: true }, ["splits waits: A split to apply"]],
    [{ chain: "" }, ["preprocess skipped: Raw spectra"]],
    [{ window: "1100–2250 nm" }, ["select done: 1100–2250 nm"]],
    [{ intervals: "running" }, ["select waits: Running…"]],
    [{ intervals: "done" }, []],
    [{ intervals: "old", window: "1100–2250 nm" }, ["select old: Out of date"]],
    [{ comparison: "running" }, ["compare waits: Running…"]],
    [{ comparison: "done" }, ["compare done: Compared"]],
    [{ comparison: "old" }, ["compare old: Out of date"]],
    [{ lock: "this" }, ["validate done: Locked"]],
    [{ lock: "other" }, ["validate old: Another was locked"]],
    [{ lock: "earlier" }, ["validate none: Locked earlier"]],
    [{ test: "hidden" }, ["validate none: Test set hidden"]],
    [{ test: "none" }, ["validate none: No test set"]],
    [{ transfer: "running" }, ["transfer waits: Running…"]],
    [{ transfer: "done" }, ["transfer done: Transferred"]],
    [{ transfer: "old" }, ["transfer old: Out of date"]],
  ];
  check(`${cases.length} changes, each in its stage only`, cases.map(([change]) => changed(change)), cases.map(([, words]) => words));
  const spoken = (change, id) => spokenStatus(id, stageStatus({ ...facts, ...change })[id]);
  check("as a screen reader says it", [spoken({ lock: "this" }, "validate"), spoken({ lock: "other" }, "validate"), spoken({ comparison: "old" }, "compare"), spoken({}, "select"), spoken({}, "explore"), spoken({ model: "" }, "model")], ["validate: Locked, done", "validate: Another was locked, out of date", "compare: Out of date", "select: All variables, skipped", "explore: Optional", "model: not started"]);
});

section("the list and the bar say what the cards say", async () => {
  const page = await openedAt("model", {}, "/?lv=4&blind=1");
  /** What a stage says of itself, as it is spoken; the bar; and the tiles it copies. */
  const says = (id) => page.evaluate((stage) => document.querySelector(`#stage-nav li a[href="#stage=${stage}"]`).getAttribute("aria-label"), id);
  const bar = () => page.evaluate(() => [...[...document.querySelectorAll("#model-bar .bar-value")].map((value) => value.textContent), document.getElementById("bar-says").textContent + document.getElementById("bar-message").textContent, document.getElementById("bar-lock").checkVisibility()]);
  const tiles = (ids) => page.evaluate((list) => list.map((id) => document.getElementById(id).textContent), ids);
  const regression = ["tile-rmsec", "tile-rmsecv", "tile-rmsep"];
  const entries = () => page.evaluate(() => globalThis.patworksPage.state().exposures.length);
  const waitFor = (id, text) => page.waitForFunction(([stage, words]) => document.querySelector(`#stage-nav li a[href="#stage=${stage}"] .stage-says`).textContent === words, [id, text], { timeout: 60000 });
  check("blind: the bar has the tiles' texts, and Lock…", [await bar(), (await tiles(regression))[2], await says("validate")], [["PLS, 4 LV", ...(await tiles(regression)), "Test results hidden", true], "hidden", "8 Validate: Test set hidden"]);
  const before = await entries();
  await page.tap("#bar-lock");
  await at(page, "validate");
  await page.waitForFunction(() => document.activeElement?.id === "reveal", null, { timeout: 5000 });
  check("Lock… goes to the button that locks, and locks nothing", [await entries() - before, (await bar())[3], await page.evaluate(() => { const box = document.getElementById("reveal").getBoundingClientRect(); return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.id; })], [0, "hidden", "reveal"]);
  await page.tap("#reveal");
  await waitFor("validate", "Locked");
  const locked = await bar();
  check("locked: the test error is in tile and bar, and the lock in list and bar", [locked, Number(locked[3]) > 0, await says("validate")], [["PLS, 4 LV", ...(await tiles(regression)), "Locked", false], true, "8 Validate: Locked, done"]);
  await chosen(page, "lv", "5");
  await waitFor("validate", "Another was locked");
  check("another number of components: another model was locked", [await bar(), await says("validate"), await says("model")], [["PLS, 5 LV", ...(await tiles(regression)), "", false], "8 Validate: Another was locked, out of date", "6 Model: PLS, 5 LV, done"]);
  const groups = () => page.evaluate(() => [...document.querySelectorAll("#stage-nav .stage-groups a")].filter((tab) => tab.querySelector("i").textContent === "!").map((tab) => tab.getAttribute("aria-label")));
  check("upright, its group has the mark too", await groups(), ["Judge, out of date"]);

  // A fit that takes a moment, and one that fails.
  await page.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
  await page.evaluate(() => ((document.getElementById("pre-filter").value = "sg1"), document.getElementById("pre-filter").dispatchEvent(new Event("change", { bubbles: true }))));
  await page.waitForFunction(() => document.getElementById("bar-says").textContent === "Fitting…", null, { timeout: 5000 });
  check("while a model is fitted the bar says so, and the list is of the model on screen", [(await bar()).slice(0, 2), await says("preprocess")], [["PLS, 5 LV", (await tiles(regression))[0]], "4 Preprocess: SNV, done"]);
  await page.evaluate(() => globalThis.patworksPage.slowWorker());
  await idle(page);
  check("and then not any more", [(await bar())[4], /^4 Preprocess: SNV, .*, done$/.test(await says("preprocess"))], ["", true]);
  await page.evaluate(() => globalThis.patworksPage.slowWorker({ delay: 1500, watchdog: 200 }));
  await page.evaluate(() => ((document.getElementById("lv").value = "6"), document.getElementById("lv").dispatchEvent(new Event("change", { bubbles: true }))));
  await waitFor("model", "Not fitted");
  await page.evaluate(() => globalThis.patworksPage.slowWorker());
  check("a fit that failed: three stages may be why, and the bar still has the model on screen", [await bar(), await says("splits"), await says("preprocess"), await says("model")], [["PLS, 5 LV", ...(await tiles(regression)), "The last change was not fitted.", false], ...["3 Splits", "4 Preprocess", "6 Model"].map((name) => `${name}: Not fitted, out of date`)]);
  await page.evaluate(() => scrollTo(0, 600));
  await page.tap("#bar-message");
  check("its words lead to the message", await page.evaluate(() => { const box = document.getElementById("error").getBoundingClientRect(); return [document.activeElement.id, box.top >= document.querySelector(".masthead").offsetHeight, box.bottom < innerHeight, document.documentElement.dataset.stage]; }), ["error", true, true, "validate"]);
  await page.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
  await chosen(page, "lv", "4");
  check("the next fit that succeeds clears it", [(await bar())[4], await says("model")], ["", "6 Model: PLS, 4 LV, done"]);

  // Cards of other stages.
  await page.evaluate(() => (location.hash = "stage=select"));
  await at(page, "select");
  check("no window chosen", await says("select"), "5 Select: All variables, skipped");
  await click(page, "ipls-run");
  await waitFor("select", "Running…");
  await page.evaluate(() => (location.hash = "stage=model")); // (it goes on)
  await waitFor("select", "All variables");
  await click(page, "grid-run");
  await waitFor("compare", "Running…");
  await waitFor("compare", "Compared");
  await chosen(page, "cv-folds", "6");
  await waitFor("compare", "Out of date");
  check("interval PLS and the comparison ran, then the folds changed", [await says("select"), await says("compare"), await says("splits"), await groups()], ["5 Select: Out of date", "7 Compare: Out of date", "3 Splits: 6 venetian blinds, done", ["Build, out of date", "Judge, out of date"]]);
  await page.evaluate(() => (location.hash = "stage=splits"));
  await at(page, "splits");
  await page.waitForFunction(() => document.getElementById("split-replace") && !document.getElementById("split-replace").disabled, null, { timeout: 30000 });
  await click(page, "split-replace");
  await click(page, "split-preview");
  await waitFor("splits", "A split to apply");
  check("a split previewed waits in Splits", await says("splits"), "3 Splits: A split to apply");
  await page.context().close();

  const classes = await openedAt("model");
  await classes.evaluate(() => (location.hash = "stage=select"));
  await at(classes, "select");
  await classes.waitForFunction(() => /^Checks the model/.test(document.getElementById("checks-model").textContent), null, { timeout: 60000 });
  await classes.tap("#ipls-run");
  await classes.waitForFunction(() => !document.getElementById("ipls-result").hidden && document.getElementById("ipls-stop").disabled, null, { timeout: 60000 });
  await asClasses(classes);
  await classes.waitForFunction(() => document.querySelector("#model-bar .bar-value").textContent.startsWith("PLS-DA"), null, { timeout: 10000 });
  check("PLS-DA after an interval PLS: its card is not there, so nothing is out of date", await classes.evaluate(() => [document.getElementById("check-ipls").classList.contains("stale"), document.getElementById("check-ipls").checkVisibility(), document.querySelector('#stage-nav li a[href="#stage=select"]').getAttribute("aria-label"), [...document.querySelectorAll("#stage-nav .stage-groups i")].map((mark) => mark.textContent).join("")]), [true, false, "5 Select: All variables, skipped", ""]);
  const both = await classes.evaluate(() => [[...document.querySelectorAll("#model-bar p")].map((part) => part.textContent), document.getElementById("ctile-lv").textContent, document.getElementById("ctile-cv-ba").textContent, document.getElementById("ctile-test-ba").textContent]);
  check("... under names that fit", await classes.evaluate(() => [...document.querySelectorAll(".bar-name")].filter((name) => name.scrollWidth > name.clientWidth).map((name) => name.textContent)), []);
  check("PLS-DA: the bar has the balanced accuracies of the tiles", both[0].slice(0, 3), [`ModelPLS-DA, ${both[1]} LV`, `Bal. acc. CV${both[2]}`, `Bal. acc. test${both[3]}`]);
  await classes.context().close();
});

section("in every stage: widths, heights, dialogs", async () => {
  const page = await openedAt("data", { late: true });
  await page.evaluate(() => ((document.getElementById("exclude-id").value = "C7"), document.getElementById("exclude-id-button").click()));
  await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length === 1 && !document.body.dataset.busy, null, { timeout: 30000 });
  const wrong = [];
  for (const width of [320, 375, 507, 768, 1024, 1194, 1366]) {
    await page.setViewportSize({ width, height: width > 1000 ? 768 : 1024 });
    for (const stage of STAGES) {
      await page.evaluate((id) => (location.hash = `stage=${id}`), stage);
      await at(page, stage);
      await page.waitForTimeout(120);
      await underHeader(page);
      const found = await page.evaluate(() => {
        const out = [];
        for (const box of [document.documentElement, document.querySelector(".side"), document.getElementById("stage-nav")]) if (box.scrollWidth > box.clientWidth) out.push(`${box.id || box.className || "the page"} is ${box.scrollWidth - box.clientWidth} px too wide`);
        for (const details of document.querySelectorAll("main details")) if (details.checkVisibility()) details.open = true;
        for (const element of document.querySelectorAll("body :is(button, select, label.button, label.check, a.button, summary, #stage-nav a, input:not([type=checkbox], [type=radio], [type=file]), .segmented)")) {
          if (!element.checkVisibility() || !element.offsetHeight) continue;
          if (element.offsetHeight < 44) out.push(`${element.id || `${element.closest("[id]")?.id} ${element.localName} ${element.textContent.trim().slice(0, 20)}`} is ${element.offsetHeight} px high`);
        }
        for (const name of document.querySelectorAll("#stage-nav b")) if (name.checkVisibility() && name.getBoundingClientRect().right + 1 < name.getBoundingClientRect().left + name.scrollWidth) out.push(`"${name.textContent}" is wider than its place`);
        for (const value of document.querySelectorAll(".bar-value")) if (value.scrollWidth > value.clientWidth) out.push(`"${value.textContent}" is cut off in the bar`);
        const bar = document.getElementById("model-bar").getBoundingClientRect();
        const last = document.getElementById("footer").checkVisibility() ? document.getElementById("footer") : document.querySelector("main");
        if (last.getBoundingClientRect().bottom + scrollY > document.documentElement.scrollHeight - bar.height) out.push("the end of the page stays under the bar");
        // What is fixed covers nothing of the column of the cards.
        const main = document.querySelector("main").getBoundingClientRect();
        const over = (box) => getComputedStyle(box).position === "fixed" && box.offsetWidth > 0 && box.getBoundingClientRect().right > main.left && box.getBoundingClientRect().left < main.right;
        for (const box of [document.querySelector(".side"), document.getElementById("stage-nav")]) if (over(box)) out.push(`${box.id || box.className} covers the cards`);
        return out;
      });
      wrong.push(...found.map((text) => `${stage}, ${width}: ${text}`));
    }
  }
  check("7 widths, 11 stages: nothing scrolls sideways, all that can be pressed is 44 px high, the edges cover nothing", [wrong.length, wrong.slice(0, 12)], [0, []]);
  // The names in the list, also those of the groups, at every width an iPad gives the page and in wider letters: by the text itself, whatever box it is in.
  const cut = [];
  const low = [];
  for (const wider of [false, true]) {
    const style = wider ? await page.addStyleTag({ content: WIDE_LETTERS }) : null;
    for (const stage of ["data", "model", "validate"]) { // (one of each group that has more than one)
      await page.evaluate((id) => (location.hash = `stage=${id}`), stage);
      await at(page, stage);
      for (const width of [320, 360, 375, 390, 430, 507, 600, 601, 639, 678, 694, 744, 768, 820, 834, 900, 901, 1024]) {
        await page.setViewportSize({ width, height: 900 });
        cut.push(...(await page.evaluate(() => [...document.querySelectorAll("#stage-nav a")].filter((link) => link.checkVisibility()).flatMap((link) => {
          const range = document.createRange();
          range.selectNodeContents((link.querySelector("b") ?? link).firstChild);
          const [text, box, mark] = [range, link, link.querySelector(".stage-mark")].map((one) => one.getBoundingClientRect());
          const beside = mark.width && mark.top < text.bottom && innerWidth > 600 ? mark.left : box.right; // (in half a window the mark is in the corner, over the name)
          return text.width > 10 && text.left >= box.left && text.right <= beside && text.top >= box.top && text.bottom <= box.bottom && box.left >= 0 && box.right <= innerWidth ? [] : [`${range} at ${innerWidth}`];
        }))).map((words) => (wider ? `${words}, wide letters` : words)));
        // (The page measures the list in the frame after it changed.)
        low.push(...(await page.evaluate(async () => {
          const [nav, root] = [document.getElementById("stage-nav"), document.documentElement];
          const kept = () => getComputedStyle(nav).position !== "sticky" || parseFloat(getComputedStyle(root).scrollPaddingTop) >= nav.offsetHeight;
          for (let frame = 0; frame < 5 && !kept(); frame++) await new Promise((next) => requestAnimationFrame(next));
          return kept() ? [] : [`${innerWidth}: ${getComputedStyle(root).scrollPaddingTop} for a list ${nav.offsetHeight} px high`];
        })));
      }
    }
    await style?.evaluate((node) => node.remove());
  }
  check("18 widths, also with wider letters: each name in the list of stages is in its place, and not under its mark", cut, []);
  check("... and what the browser scrolls to stops under the list, also where that takes two rows", low, []);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.evaluate(() => (location.hash = "stage=data"));
    await at(page, "data");
    await underHeader(page);
    const header = await page.evaluate(() => [document.querySelector(".masthead").offsetHeight, getComputedStyle(document.documentElement).getPropertyValue("--head")]);
    const off = await page.evaluate(() => {
      const dialog = document.getElementById("ask");
      dialog.showModal();
      const { left, right, top, bottom } = dialog.getBoundingClientRect();
      dialog.close();
      return [Math.round(left + right - document.documentElement.clientWidth), Math.round(top + bottom - innerHeight)];
    });
    check(`${size.width} x ${size.height}: the header of Data is one row (upright: the buttons under the name), and a question stands in the middle`, [header, off], [size.width > 900 ? [63, "63px"] : [88, "88px"], [0, 0]]);
    await page.locator("#open-library").tap();
    await page.waitForSelector("#library[open]");
    const drawer = await page.evaluate(() => {
      const { left, right, top, bottom } = document.getElementById("library").getBoundingClientRect();
      return [innerWidth - right, right - left, top, innerHeight - bottom, document.documentElement.scrollWidth - innerWidth];
    });
    await page.keyboard.press("Escape");
    check(`${size.width} x ${size.height}: the Library stands at the right edge over the whole height, and makes nothing wider`, drawer, [0, 440, 0, 0, 0]);
  }
  await page.context().close();
});

section("something happens in another stage", async () => {
  const page = await openedAt("data", { late: true }); // (a new size, then a press at once: a slow machine measures the header in between)
  const said = () => page.evaluate(() => {
    const [line, close, bar] = ["file-status", "status-close", "model-bar"].map((id) => document.getElementById(id).getBoundingClientRect());
    const over = document.elementFromPoint(line.x + 20, line.y + line.height / 2)?.id;
    return "message" in document.documentElement.dataset ? [document.getElementById("file-status").textContent, over, Math.round(bar.top - line.bottom), close.width, close.height, close.right <= line.right && close.bottom <= line.bottom] : null;
  });
  const recipeText = () => page.evaluate(() => document.getElementById("recipe").textContent);
  const give = (text, name = "other.json") => page.setInputFiles("#recipe-open", { name, mimeType: "application/json", buffer: Buffer.from(text) });
  const first = await recipeText();
  check("no message yet, and no room for one", [await said(), await page.isVisible("#status-close")], [null, false]);

  // The message line: over the page, where it moves nothing; not under a finger.
  const places = () => page.evaluate(() => [...document.querySelectorAll("header :is(button, label), main :is(button, select, canvas)")].filter((element) => element.id !== "status-close" && element.checkVisibility()).map((element) => { const { x, y } = element.getBoundingClientRect(); return `${element.id} ${x},${y}`; }).join());
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(300);
    const before = await places();
    await give("{}", "none.json");
    await page.waitForFunction(() => /none\.json/.test(document.getElementById("file-status").textContent) && "message" in document.documentElement.dataset, null, { timeout: 20000 });
    const now = await said();
    check(`${size.width} x ${size.height}: a file refused is said just above the bar, with a Close; nothing moved, and the stage stays`, [/^none\.json was not opened/.test(now[0]), ...now.slice(1), (await places()) === before, (await where(page))[1]], [true, "file-status", 8, 44, 44, true, true, "data"]);
    // The end of the page comes out from under it, so that it covers nothing for good. (The page is longer by its height from the next frame on.)
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--said") === `${document.getElementById("file-status").offsetHeight + 8}px`, null, { timeout: 10000 });
    await page.evaluate(() => scrollTo(0, 1e6));
    await page.waitForTimeout(100);
    check("... and the last lines of the page can be scrolled above it", await page.evaluate(() => document.getElementById("footer").getBoundingClientRect().bottom <= document.getElementById("file-status").getBoundingClientRect().top), true);
    await page.tap("#status-close");
    check("... closed", [await said(), await page.evaluate(() => document.activeElement.id)], [null, "stage-title"]);
  }
  await page.setViewportSize(SIZES[0]);
  let held = null;
  const press = await pressWhile(page, "#preset-full", async () => {
    await page.evaluate(() => (document.getElementById("file-status").textContent = "Written while a button is pressed."));
    await page.waitForTimeout(100);
    held = await said();
  }, { how: "touch" });
  check("written while a button is pressed: shown once the press has its click", [press[0], held, press[2] !== null, (await said())?.[0]], [true, null, true, "Written while a button is pressed."]);

  // A recipe: Preprocess, where its card has the Stop, for who is still where the file was chosen.
  await chosen(page, "pre-filter", "sg1");
  const other = await recipeText();
  await chosen(page, "pre-filter", "none");
  await page.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
  await give(other);
  await at(page, "preprocess");
  check("a recipe chosen in Data: Preprocess, while it is fitted, with its card first", await page.evaluate(() => [document.getElementById("recipe-text").textContent, document.getElementById("recipe-card").getBoundingClientRect().bottom < document.getElementById("chart-spectra").getBoundingClientRect().top]), ["Fitting its model…", true]);
  await page.evaluate(() => globalThis.patworksPage.slowWorker());
  await idle(page);
  await page.waitForFunction(() => /^Opened other\.json/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await page.goBack();
  await at(page, "data");
  await page.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
  await page.evaluate(() => { // (gone on before the file is read)
    const read = File.prototype.text;
    File.prototype.text = async function text() {
      await new Promise((done) => (globalThis.readOn = done));
      return read.call(this);
    };
  });
  await give(first, "first.json");
  await page.waitForFunction(() => globalThis.readOn, null, { timeout: 10000 });
  await page.tap('#stage-nav li a[href="#stage=validate"]');
  await at(page, "validate");
  await page.evaluate(() => globalThis.readOn());
  await page.waitForFunction(() => document.getElementById("recipe-text").textContent === "Fitting its model…", null, { timeout: 20000 });
  const stayed = (await where(page))[1];
  await page.waitForFunction(() => document.getElementById("bar-message").checkVisibility(), null, { timeout: 5000 });
  const words = await page.evaluate(() => document.getElementById("bar-message").textContent);
  await page.tap("#bar-message");
  await at(page, "preprocess");
  check("... the bar says that the recipe is being fitted, and leads to its Stop", [words, await page.evaluate(() => [document.activeElement.id, document.activeElement.checkVisibility()])], ["Fitting the recipe…", ["recipe-stop", true]]);
  await page.goBack();
  await at(page, "validate");
  await page.evaluate(() => globalThis.patworksPage.slowWorker());
  await page.waitForFunction(() => /^Opened first\.json/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  check("a recipe whose person has gone on: they stay where they are", [stayed, (await where(page))[1]], ["validate", "validate"]);

  // The Stop of a long fit (with a recipe whose steps the controls cannot show in use).
  const swapped = JSON.parse(other);
  swapped.steps.splice(0, 2, swapped.steps[1], swapped.steps[0]);
  await page.evaluate(() => (globalThis.readOn = null));
  await give(JSON.stringify(swapped), "swapped.json");
  await page.waitForFunction(() => globalThis.readOn, null, { timeout: 10000 });
  await page.evaluate(() => globalThis.readOn());
  await page.waitForFunction(() => /^Opened swapped\.json/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await page.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
  await page.evaluate(() => ((document.getElementById("cv-folds").value = "7"), document.getElementById("cv-folds").dispatchEvent(new Event("change", { bubbles: true }))));
  await page.locator("#fit-bar").waitFor({ timeout: 20000 });
  const [stop, over] = await page.evaluate(() => {
    const [box, line, bar] = ["fit-bar", "file-status", "model-bar"].map((id) => document.getElementById(id).getBoundingClientRect());
    return [Math.round(bar.top - box.bottom), line.bottom <= box.top];
  });
  check("the Stop of a long fit stands 8 px above the bar, and the message above it", [stop, over], [8, true]);
  await page.evaluate(() => globalThis.patworksPage.slowWorker());
  await idle(page);
  await page.context().close();
});

section("the way to a card in another stage", async () => {
  const page = await openedAt("splits");
  await page.waitForFunction(() => document.getElementById("split-replace") && !document.getElementById("split-replace").disabled, null, { timeout: 30000 });
  await click(page, "split-replace");
  await click(page, "split-preview");
  await applySplitCard(page, { blind: false });
  const withSplit = await page.evaluate(() => document.getElementById("recipe").textContent);
  /** What has the keyboard; is it in view, with nothing over it. */
  const focused = () => page.evaluate(() => {
    const element = document.activeElement;
    const { x, y, width, height } = element.getBoundingClientRect();
    return [element.id, element.contains(document.elementFromPoint(x + width / 2, y + height / 2))];
  });
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.evaluate(() => (location.hash = "stage=model"));
    await at(page, "model");
    await page.tap("#split-banner-restore");
    await at(page, "splits");
    await page.waitForTimeout(200);
    check(`${size.width} x ${size.height}: the notice of a split stands in Model too, and leads to its Restore in Splits`, await focused(), ["split-confirm", true]);
  }
  await page.context().close();

  const plain = await openedAt("preprocess");
  await plain.setInputFiles("#recipe-open", { name: "split.json", mimeType: "application/json", buffer: Buffer.from(withSplit) });
  await plain.waitForFunction(() => /^Opened split\.json/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await plain.tap("#recipe-split");
  await at(plain, "splits");
  await plain.waitForTimeout(200);
  check("the rows of a recipe are shown in Splits", await plain.evaluate(() => [document.activeElement.id, document.getElementById("split-apply").checkVisibility()]), ["split-title", true]);
  await plain.context().close();

  // Batches: a cross-validation that is not used says so in every stage.
  const own = await openedAt("splits");
  const csv = [["id", "batch", "protein", ...Array.from({ length: 40 }, (_, j) => 1100 + 10 * j)], ...Array.from({ length: 20 }, (_, i) => [`S${i + 1}`, `B${1 + (i >> 2)}`, 5 + ((i * 7) % 11) / 2, ...Array.from({ length: 40 }, (_, j) => (0.3 + 0.01 * ((i * 7) % 11) * Math.exp(-(((j - 20) / 6) ** 2)) + 0.05 * ((i * 5) % 7) * Math.exp(-(((j - 32) / 5) ** 2)) + 0.001 * Math.sin(i * 13 + j * 3)).toFixed(5))])].map((row) => row.join(",")).join("\n");
  await openSpectra(own, { name: "batches.csv", mimeType: "text/csv", buffer: Buffer.from(csv) }, "batches.csv");
  await chosen(own, "cv-method", "venetian");
  await click(own, "batch-whole");
  await own.waitForFunction(() => !document.getElementById("batch-refusal").hidden, null, { timeout: 30000 });
  await own.evaluate(() => (location.hash = "stage=code"));
  await at(own, "code");
  await own.evaluate(() => scrollTo(0, 2000));
  await own.tap("#bar-message");
  const refusal = await own.evaluate(() => [document.getElementById("bar-message").textContent, document.activeElement.id, document.documentElement.dataset.stage]);
  await own.tap("#batch-keep");
  await idle(own);
  await own.waitForTimeout(200);
  check("a split of batches not used: the bar leads to why, in Code too; Keep batches whole there leaves the keyboard on the page", [refusal, await own.evaluate(() => [document.activeElement.id, document.getElementById("batch-refusal").hidden, document.documentElement.dataset.stage])], [["The last change was not fitted.", "batch-refusal", "code"], ["stage-title", true, "code"]]);
  await own.context().close();
});

section("a plot in another stage", async () => {
  /** The coefficients after a change of the preprocessing, made while they are on screen or in another stage. */
  const drawn = async (stage) => {
    const page = await openedAt("select");
    await page.evaluate((id) => (location.hash = `stage=${id}`), stage);
    await at(page, stage);
    await chosen(page, "pre-filter", "sg1");
    await page.evaluate(() => (location.hash = "stage=select"));
    await at(page, "select");
    await page.waitForTimeout(300);
    const image = await page.evaluate(() => [document.getElementById("chart-coef").width, document.getElementById("chart-coef").toDataURL()]);
    await page.context().close();
    return image;
  };
  const [on, off] = [await drawn("select"), await drawn("preprocess")];
  check("the coefficients of a model fitted in Preprocess are drawn when Select comes, as if they had been on screen", [on[0] > 300, off[0], off[1] === on[1]], [true, on[0], true]);

  // Checks that end while their stage is not on screen. These plots choose their range as they draw.
  // (What the run says waits until the person is in the other stage, or a fast one would end before.)
  const page = await openedAt("transfer", { held: true });
  const goTo = async (stage) => {
    await page.evaluate((id) => (location.hash = `stage=${id}`), stage);
    await at(page, stage);
    await page.waitForTimeout(300);
  };
  await page.tap("#transfer-example");
  await page.waitForFunction(() => !document.getElementById("transfer-run").disabled, null, { timeout: 60000 });
  const runs = [["transfer", "transfer", ["chart-transfer"]], ["select", "ipls", ["chart-ipls"]], ["validate", "perm", ["chart-perm"]], ["compare", "grid", ["chart-grid-pls", "chart-grid-pcr"]]];
  for (const again of [false, true]) {
    // (The second run is of another window: the axes would keep the numbers of the first.)
    if (again) await chosen(page, "window-to", "1300");
    for (const [stage, id, plots] of runs) {
      if (again && id !== "ipls") continue;
      await goTo(stage);
      await page.evaluate(() => globalThis.holdChecks(true));
      await click(page, `${id}-run`);
      await goTo("model");
      check(`${id}: still running when its stage is left`, await page.evaluate((name) => document.getElementById(`${name}-stop`).disabled, id), false);
      await page.evaluate(() => globalThis.holdChecks(false));
      await page.waitForFunction((name) => document.getElementById(`${name}-stop`).disabled && !document.getElementById(`${name}-result`).hidden, id, { timeout: 90000 });
      await goTo(stage);
      const images = () => page.evaluate((ids) => ids.map((name) => document.getElementById(name).toDataURL()), plots);
      const first = await images();
      await page.setViewportSize({ width: 1000, height: 768 });
      await page.waitForTimeout(200);
      await page.setViewportSize(SIZES[0]);
      await page.waitForTimeout(200);
      const next = await images();
      check(`${plots.join(" and ")}, of a run that ended in another stage${again ? ", the second time in another window" : ""}: drawn as when drawn again`, first.map((image, k) => image === next[k] && image.length > 3000), plots.map(() => true));
    }
  }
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
  // A message that sends to a card says in which stage it is (placeOf). Not those that stand in the same stage, or in a script.
  const cards = ["Curation", "Calibration and test", "Cross-validation", "Batches", "Preprocessing", "Latent variables", "Classes"];
  const here = [/see the message under Batches/, /Under Batches, first keep batches whole/];
  const bare = files.slice(1).flatMap((name) => readFileSync(join(web, name), "utf8").split("\n").filter((line) => !/^\s*(\/\/|\/?\*)/.test(line) && new RegExp(`\\bunder (${cards.join("|")})\\b`, "i").test(line) && !here.some((one) => one.test(line))).map((line) => `${name}: ${line.trim().slice(0, 120)}`));
  check("no message sends to a card without its stage", bare, []);
  const were = globalThis.document;
  globalThis.document = { documentElement: { dataset: { view: "stages" } } };
  const names = LISTED.map(listName);
  const wrong = cards.filter((card) => !names.some((name) => placeOf(card) === `${card} in stage ${name}`));
  globalThis.document = were;
  check("... by a name that the list has, and in one page by its own", [wrong, placeOf("Batches")], [[], "Batches"]);
});

section("where a text sends to", async () => {
  // The Spectra plot stands in five stages, the list with Restore in two.
  const page = await openedAt("select");
  await click(page, "drag-exclude");
  await idle(page);
  const seen = [];
  for (const stage of ["data", "explore", "preprocess", "select", "model"]) {
    await page.evaluate((id) => (location.hash = `stage=${id}`), stage);
    await at(page, stage);
    seen.push(await page.evaluate(() => { const hint = document.getElementById("spectra-hint"); return hint.checkVisibility() && /; restore them under Curation in stage 1 Data\.$/.test(hint.textContent); }));
  }
  await page.evaluate(() => ((document.getElementById("exclude-id").value = "C7"), document.getElementById("exclude-id-button").click()));
  await page.waitForFunction(() => globalThis.patworksPage.state().excluded.length === 1, null, { timeout: 30000 });
  await idle(page);
  const restore = () => page.evaluate(() => [...document.querySelectorAll("#curation button")].filter((button) => button.textContent === "Restore" && button.checkVisibility()).length);
  const inModel = await restore();
  await page.evaluate(() => (location.hash = "stage=data"));
  await at(page, "data");
  check("dragging to exclude: in each stage with the plot its hint names the stage that has the list with Restore", [seen, inModel, await restore()], [[true, true, true, true, true], 0, 1]);
  await page.context().close();
});

section("a text written in one view and read in the other", async () => {
  const page = await opened("/?lv=4");
  const texts = () => page.evaluate(() => {
    const found = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) if (!walk.currentNode.parentElement.closest("script, pre, textarea")) found.push(walk.currentNode.data);
    for (const node of document.querySelectorAll("[data-room]")) found.push(node.dataset.room);
    return found;
  });
  const cards = "Curation|Calibration and test|Cross-validation|Batches|Preprocessing|Latent variables|Classes";
  const placed = async () => (await texts()).filter((text) => new RegExp(`(${cards}) in stage \\d`).test(text)).length;
  const bare = async () => (await texts()).filter((text) => new RegExp(`\\bunder (${cards})\\b(?! in stage \\d)|which is open`).test(text));
  const said = () => page.evaluate(() => { const line = document.getElementById("file-status"); return [!document.documentElement.dataset.stage || "message" in document.documentElement.dataset, (/[^.]* now offers/.exec(line.textContent) ?? [line.textContent])[0].trim()]; });
  // A note on the recipe's card, the hint of the plot, and the line about a file.
  const recipe = JSON.parse(await page.textContent("#recipe"));
  recipe.validation = { ...recipe.validation, design: "venetian", designFolds: 5, split: "whole-batches" };
  await page.setInputFiles("#recipe-open", { name: "whole.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(recipe)) });
  await page.waitForFunction(() => /whole\.json/.test(document.getElementById("file-status").textContent) && !document.body.dataset.busy && !document.getElementById("recipe-card").hidden, null, { timeout: 30000 });
  await idle(page);
  await click(page, "drag-exclude");
  await page.setInputFiles("#analysis-open", join(root, "tools/fixtures/saved/v4-split-blind.json"));
  await page.waitForFunction(() => /now offers that split/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  const inPage = [await placed(), (await texts()).filter((text) => new RegExp(`\\bunder (${cards})\\b`).test(text)).length >= 2, await said()];
  await page.waitForTimeout(2100);
  await page.tap("#view-stages");
  await at(page, "data");
  const inStages = [await bare(), await placed() >= 3, await said()];
  await page.evaluate(() => (location.hash = "stage=model"));
  await at(page, "model");
  const later = await said();
  await page.tap("#view-page");
  await at(page, null);
  const back = [await placed(), (await said())[1]];
  await page.tap("#view-stages");
  await at(page, "model");
  const again = [await bare(), await said()];
  const SPLITS = [true, "Calibration and test in stage 3 Splits now offers"];
  check("written in one page: it names no stage there; in stages it names them, the message stays until that one, and no stage is named in one page again", [inPage, inStages, later, back, again], [[0, true, [true, "Calibration and test (which is open) now offers"]], [[], true, SPLITS], SPLITS, [0, "Calibration and test now offers"], [[], SPLITS]]);
  await page.tap("#status-close");
  for (const [button, stage] of [["#view-page", null], ["#view-stages", "model"]]) (await page.tap(button), await at(page, stage));
  check("... and closed, it does not come back with the view", (await said())[0], false);
  // Written in stages: the hint, the note and the message, read in one page.
  await page.setInputFiles("#analysis-open", { name: "none.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await page.waitForFunction(() => /none\.json/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await page.waitForTimeout(2100);
  await page.tap("#view-page");
  await at(page, null);
  await page.evaluate(() => (location.hash = "stage=select"));
  await at(page, "select");
  check("a message that names no stage goes with the view", (await said())[0], false);
  await page.setInputFiles("#analysis-open", join(root, "tools/fixtures/saved/v4-split-blind.json"));
  await page.waitForFunction(() => /now offers that split/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  for (const id of ["drag-window", "drag-exclude"]) await click(page, id);
  const written = [await bare(), await said()];
  await page.tap("#view-page");
  await at(page, null);
  check("written in stages, read in one page: no text names a stage", [written, await placed(), await said()], [[[], SPLITS], 0, [true, "Calibration and test now offers"]]);
  await page.context().close();
});

section("a message, and the red words of a split", async () => {
  const page = await openedAt("data");
  const said = () => page.evaluate(() => ("message" in document.documentElement.dataset ? document.getElementById("file-status").textContent : null));
  const goTo = async (stage) => {
    await page.evaluate((id) => (location.hash = `stage=${id}`), stage);
    await at(page, stage);
  };
  await page.setInputFiles("#analysis-open", join(root, "tools/fixtures/saved/v4-split-blind.json"));
  await page.waitForFunction(() => /now offers that split/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await page.waitForFunction(() => document.getElementById("split-apply")?.hidden === false, null, { timeout: 30000 });
  const offered = await said();
  await page.waitForTimeout(2100); // (one that has only just come stays)
  await goTo("splits");
  const inSplits = await said();
  await goTo("model");
  check("a saved analysis with a split: the message names the stage of the card, stays when the person goes there, and is gone in the next", [/ Calibration and test in stage 3 Splits now offers that split/.test(offered), inSplits === offered, await said()], [true, true, null]);
  // A message that names a stage waits for that one, whatever is on screen on the way, or for its Close.
  for (const size of SIZES) {
    const upright = size.height > size.width;
    await page.setViewportSize(size);
    const told = async () => {
      for (const stage of ["model", "data"]) await goTo(stage);
      await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
      await page.setInputFiles("#analysis-open", join(root, "tools/fixtures/saved/v4-split-blind.json"));
      await page.waitForFunction(() => /now offers that split/.test(document.getElementById("file-status").textContent) && "message" in document.documentElement.dataset, null, { timeout: 30000 });
      await page.waitForTimeout(2100);
    };
    await told();
    const ways = [];
    if (upright) { // (the way there by touch: the group leads to its stage that was on screen last)
      await page.tap("#stage-nav .stage-groups a >> text=Build");
      await at(page, "model");
    } else await goTo("model");
    ways.push(await said());
    await goTo("explore");
    ways.push(await said());
    await page.tap("#view-page");
    await at(page, null);
    await page.tap("#view-stages");
    await at(page, "explore");
    ways.push(await said());
    await goTo("model");
    await page.tap(upright ? '#stage-nav .listed ul a[href="#stage=splits"]' : '#stage-nav a[href="#stage=splits"]');
    await at(page, "splits");
    ways.push(await said());
    await goTo("model");
    check(`${size.width} x ${size.height}: a message that names a stage is there in each one on the way, after a visit to one page too, and in that stage; and gone in the next`, [ways.map((text) => text === offered), await said()], [[true, true, true, true], null]);
    await told();
    await goTo("explore");
    await page.tap("#status-close");
    const closed = [await said()];
    for (const stage of ["model", "splits"]) (await goTo(stage), closed.push(await said()));
    check(`${size.width} x ${size.height}: ... and its Close closes it for good`, closed, [null, null, null]);
  }
  await page.setViewportSize(SIZES[0]);

  // A split after its file's test results were seen: in red, whatever the stage. (In one page the button of the card says it.)
  const rows = Array.from({ length: 24 }, (_, i) => [`S${i + 1}`, i % 4 === 3 ? "test" : "calibration", (5 + ((i * 7) % 11) / 2).toFixed(2)]);
  const csv = [["id", "role", "protein", ...Array.from({ length: 40 }, (_, j) => 1100 + 10 * j)], ...rows.map(([id, role, y], i) => [id, role, y, ...Array.from({ length: 40 }, (_, j) => (0.3 + 0.02 * y * Math.exp(-(((j - 20) / 6) ** 2)) + 0.05 * ((i * 5) % 7) * Math.exp(-(((j - 32) / 5) ** 2)) + 0.001 * Math.sin(i * 13 + j * 3)).toFixed(5))])].map((cells) => cells.join(",")).join("\n");
  await goTo("data");
  await openSpectra(page, { name: "own.csv", mimeType: "text/csv", buffer: Buffer.from(csv) }, "own.csv");
  await page.waitForTimeout(2100);
  const red = () => page.evaluate(() => [...document.querySelectorAll(".split-late")].filter((words) => words.checkVisibility() && /after seeing test results/.test(words.textContent) && getComputedStyle(words).color === "rgb(220, 60, 61)").length);
  const none = await red();
  await goTo("splits");
  check("a message about a file is gone in the next stage", await said(), null);
  await page.waitForFunction(() => document.getElementById("split-replace") && !document.getElementById("split-replace").disabled, null, { timeout: 30000 });
  await click(page, "split-replace");
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.evaluate(() => document.getElementById("split-preview").scrollIntoView({ block: "center" }));
    const place = () => page.evaluate(() => [scrollY, ...["split-preview", "split-see", "split-solver"].map((id) => document.getElementById(id).getBoundingClientRect().y)].join());
    const seen = () => page.evaluate(() => getComputedStyle(document.getElementById("split-see")).visibility);
    const was = [await place(), await seen()];
    await page.tap("#split-preview");
    await page.waitForFunction(() => !document.getElementById("split-apply").hidden && !document.getElementById("split-preview").disabled, null, { timeout: 30000 });
    const now = [await place(), await seen()];
    await page.tap("#split-see");
    await page.waitForTimeout(100);
    const shown = await page.evaluate(() => [document.activeElement.id, ["split-from", "split-plot"].map((id) => { const box = document.getElementById(id).getBoundingClientRect(); return box.top >= 0 && box.top < document.getElementById("model-bar").getBoundingClientRect().top && document.getElementById(id).contains(document.elementFromPoint(box.x + 5, box.y + 5)); })]);
    check(`${size.width} x ${size.height}: after Preview, See the proposal is beside it, in a place kept for it, and leads there`, [was[1], now, shown], ["hidden", [was[0], "visible"], ["split-proposal", [true, true]]]);
    await page.selectOption("#split-method", "kennard-stone"); // (another choice: the proposal is gone)
  }
  await page.setViewportSize(SIZES[0]);
  check("... and the card does not name a button that the stages do not have", await page.evaluate(() => /Calibration\/test/.test(document.getElementById("split-body").textContent)), false);
  await page.tap("#split-preview");
  await applySplitCard(page, { blind: false });
  const each = [];
  for (const stage of STAGES) {
    await goTo(stage);
    each.push(await red());
  }
  await page.tap("#view-page");
  await at(page, null);
  check("a split chosen after test results were seen: said in red in every stage (as in one page, once), and not before", [none, each.filter((count) => count !== 1).length, await red()], [0, 0, 1]);
  await page.context().close();
});

section("a message that comes while the browser tells of sizes", async () => {
  // Seen in WebKit once in twelve runs: a file is read, and what the page says of it comes between two observers of one frame.
  const page = await opened("/#stage=data");
  const before = errors.length;
  const got = await page.evaluate(async () => {
    const [message, probe] = [document.getElementById("file-status"), document.createElement("div")];
    let deep = document.querySelector("main");
    for (let k = 0; k < 12; k++) deep = deep.appendChild(document.createElement("div")); // (told of its size after all that the page watches)
    deep.append(probe);
    const frames = async (count) => { for (let k = 0; k < count; k++) await new Promise(requestAnimationFrame); };
    const said = [];
    let words = "";
    new ResizeObserver(() => (message.textContent = words)).observe(probe);
    await frames(3);
    for (const text of ["Opened a file.", "Opened a file, with a few words about it, and then some more, so that it takes more than one line of the page.", ""]) {
      words = text;
      probe.style.height = `${text.length + 1}px`;
      await frames(3);
      said.push(["message" in document.documentElement.dataset, document.documentElement.style.getPropertyValue("--said") === (text ? `${message.offsetHeight + 8}px` : "0px")]);
    }
    return said;
  });
  await page.waitForTimeout(100);
  check("shown and hidden, with room for it under the page, and no error", [got, errors.slice(before)], [[[true, true], [true, true], [false, true]], []]);
  await page.context().close();
});

section("a message that makes the page need a scroll bar", async () => {
  // Where a scroll bar takes its width from the page, all that the page watches gets narrower with it: once, and not in the frame that measured the message.
  const barred = await launchBrowser({ bars: true });
  for (const size of [...SIZES, { width: 375, height: 700 }]) {
    const context = await barred.newContext({ viewport: size, hasTouch: true, serviceWorkers: "block" });
    const page = leftLoaded(await context.newPage());
    const own = [];
    page.on("pageerror", (error) => own.push(error.message));
    await page.goto(`${origin}/#stage=data`);
    await loadedPage(page);
    await idle(page);
    const came = [];
    for (const stage of ["data", "compare", "predict"]) {
      await page.evaluate((id) => (location.hash = `stage=${id}`), stage);
      await at(page, stage);
      const say = (words) => page.evaluate(async (text) => {
        document.getElementById("file-status").textContent = text;
        for (let frame = 0; frame < 5; frame++) await new Promise(requestAnimationFrame);
        const { scrollHeight, clientHeight } = document.documentElement;
        return scrollHeight > clientHeight;
      }, words);
      await say("");
      await page.setViewportSize({ width: size.width, height: 6000 });
      const height = (await page.evaluate(() => document.body.offsetHeight)) + 10; // (the window in which the stage just fits)
      await page.setViewportSize({ width: size.width, height });
      const [before, after] = [await say(""), await say("Opened a file, with a few words about it.")];
      came.push([before, after]);
    }
    check(`${size.width} px wide: it comes with the message in three stages, and no page logs an error`, [came, own], [Array(3).fill([false, true]), []]);
    await context.close();
  }
  await barred.close();
});

section("a message from one page whose advice was followed, or that sends nowhere", async () => {
  const said = (page) => page.evaluate(() => ("message" in document.documentElement.dataset ? document.getElementById("file-status").textContent : null));
  const to = async (page, view, stage) => {
    await page.tap(`#view-${view}`);
    await at(page, stage);
    await page.waitForFunction(() => Boolean(document.getElementById("stage-title"))); // (loaded with the first)
    await page.waitForTimeout(200);
  };
  const lines = readFileSync(join(root, "tools/fixtures/saved/made-up.csv"), "utf8").trim().split("\n").map((line) => line.split(","));
  for (const line of lines.slice(1)) line[18] = "";
  const gaps = lines.map((line) => line.join(",")).join("\n");
  for (const size of SIZES) {
    for (const seen of [false, true]) {
      const page = await opened("/?lv=4", size);
      const name = `${size.width} x ${size.height}, ${seen ? "back from" : "before the first visit to"} the stages`;
      if (seen) for (const [view, stage] of [["stages", "data"], ["page", null]]) await to(page, view, stage);
      const offer = async (file) => {
        await page.setInputFiles("#analysis-open", { name: file, mimeType: "application/json", buffer: readFileSync(join(root, "tools/fixtures/saved/v4-split-blind.json")) });
        await page.waitForFunction((which) => document.getElementById("file-status").textContent.startsWith(which) && document.getElementById("split-apply")?.hidden === false, file, { timeout: 30000 });
      };
      // The split it offers is put to use in one page.
      await offer("a.json");
      await page.check("#split-replace");
      await applySplitCard(page, { blind: true });
      const [shown, kept] = await page.evaluate(() => [document.getElementById("file-status").textContent, Boolean(globalThis.patworksPage.split().split)]);
      await to(page, "stages", "data");
      check(`${name}: a split applied in one page, as the message there asked for: it does not come over the stages`, [/now offers that split/.test(shown), kept, await said(page)], [true, true, null]);
      await to(page, "page", null);
      // Gaps, filled long ago.
      await page.setInputFiles("#spectra-open", { name: "hole.csv", mimeType: "text/csv", buffer: Buffer.from(gaps) });
      await page.click("#ask-yes");
      await page.waitForFunction(() => /^Opened hole/.test(document.getElementById("file-status").textContent) && !document.body.dataset.busy, null, { timeout: 60000 });
      await to(page, "stages", "data");
      check("... nor what was said of the gaps of a file", [/has no value in any spectrum; exclude that range/.test(await page.textContent("#file-status")), await said(page)], [true, null]);
      await page.context().close();
    }
    // Not followed: it was, but that was taken back and the same said again; or another control of the same stage was used.
    {
      const page = await opened("/?lv=4", size);
      const offer = async () => {
        await page.evaluate(() => (globalThis.before = document.getElementById("file-status").firstChild));
        await page.setInputFiles("#analysis-open", { name: "a.json", mimeType: "application/json", buffer: readFileSync(join(root, "tools/fixtures/saved/v4-split-blind.json")) });
        await page.waitForFunction(() => document.getElementById("file-status").firstChild !== globalThis.before && /now offers that split/.test(document.getElementById("file-status").textContent) && document.getElementById("split-apply")?.hidden === false, null, { timeout: 30000 });
        await idle(page);
      };
      await offer();
      await page.check("#split-replace");
      await applySplitCard(page, { blind: true });
      await page.check("#split-confirm");
      await page.tap("#split-restore");
      await page.waitForFunction(() => !globalThis.patworksPage.split().split, null, { timeout: 30000 });
      await idle(page);
      await offer();
      await to(page, "stages", "data");
      const again = await said(page);
      await to(page, "page", null);
      await page.tap("#cv-folds");
      await to(page, "stages", "data");
      check(`${size.width} x ${size.height}: a split applied and taken back before the same was said again is not what it asks for, nor is a tap in the field of the folds: it comes over the stages`, [again, await said(page)].map((text) => /in stage 3 Splits now offers that split/.test(text)), [true, true]);
      // The other card that such a message sends to. (Its words as openAnalysisNow() has them.)
      await to(page, "page", null);
      await page.setInputFiles("#analysis-open", join(root, "tools/fixtures/saved/v2.json"));
      await page.waitForFunction(() => /^(?!a\.json).+/.test(document.getElementById("file-status").textContent) && !document.body.dataset.busy && !document.getElementById("remove-copied").hidden, null, { timeout: 30000 });
      const seen = [];
      for (const remove of [false, true]) {
        await page.evaluate(() => (document.getElementById("file-status").textContent = "b.json was not opened. Remove copied entries (under Curation) to make room, or open it and accept. Nothing changed."));
        if (remove) {
          await page.click("#remove-copied");
          await page.click("#ask-yes");
          await page.waitForFunction(() => document.getElementById("remove-copied").hidden, null, { timeout: 30000 });
        }
        await page.evaluate(() => (location.hash = "stage=explore"));
        await at(page, "explore");
        await page.waitForTimeout(200);
        seen.push(Boolean(await said(page)));
        await to(page, "page", null);
      }
      check("... and one that says to remove copied entries comes until they are removed", seen, [true, false]);
      await page.context().close();
    }
    // The first visit to the stages, with the advice still to follow. (Blind, so that no warning stands before the button.)
    const page = await opened("/?lv=4&blind=1", size);
    await page.setInputFiles("#analysis-open", join(root, "tools/fixtures/saved/v4-split-blind.json"));
    await page.waitForFunction(() => /now offers that split/.test(document.getElementById("file-status").textContent) && document.getElementById("split-apply")?.hidden === false, null, { timeout: 30000 });
    await to(page, "stages", "data");
    const offered = await said(page);
    await page.evaluate(() => (location.hash = "stage=splits"));
    await at(page, "splits");
    const there = await said(page);
    await page.tap("#split-see");
    await page.waitForTimeout(200);
    const free = await page.evaluate(() => {
      const [button, plot] = ["split-apply", "split-plot"].map((id) => document.getElementById(id).getBoundingClientRect());
      return [[button.x + 20, button.y + 4], [button.x + 20, button.bottom - 4], [plot.x + 5, plot.y + 5], [plot.x + 5, plot.bottom - 5]].map(([x, y]) => document.elementFromPoint(x, y)?.id);
    });
    check(`${size.width} x ${size.height}: not followed yet, it comes with the first visit and is there in Splits; See the proposal shows the picture and the button that it speaks of, both whole and under nothing`, [/Calibration and test in stage 3 Splits now offers/.test(offered), there === offered, free], [true, true, ["split-apply", "split-apply", "split-plot", "split-plot"]]);
    await page.context().close();
  }
  for (const size of SIZES) {
    // The other advice for that stage: batches that a saved analysis splits are kept whole in one page.
    const page = await opened("/", size);
    await openSpectra(page, join(root, "tools/fixtures/saved/made-up-batches.csv"), "made-up-batches.csv");
    await page.setInputFiles("#analysis-open", join(root, "tools/fixtures/saved/v4-rows-batches.json"));
    await page.waitForFunction(() => /^Opened v4-rows-batches/.test(document.getElementById("file-status").textContent) && !document.body.dataset.busy, null, { timeout: 30000 });
    await to(page, "stages", "data");
    const asks = await said(page);
    await to(page, "page", null);
    await page.check("#batch-whole");
    await idle(page);
    await to(page, "stages", "data");
    check(`${size.width} x ${size.height}: a message that says to change the cross-validation comes over the stages until batches are kept whole`, [/change the design under Cross-validation in stage 3 Splits to keep them whole/.test(asks ?? ""), await said(page)], [true, null]);
    await page.context().close();
    // Another split applied in one page: the model that the message is about is gone, and so is the message.
    const other = await opened("/", size);
    await openSpectra(other, join(root, "tools/fixtures/saved/made-up-batches.csv"), "made-up-batches.csv");
    await other.setInputFiles("#analysis-open", join(root, "tools/fixtures/saved/v4-rows-batches.json"));
    await other.waitForFunction(() => /^Opened v4-rows-batches/.test(document.getElementById("file-status").textContent) && !document.body.dataset.busy, null, { timeout: 30000 });
    await other.tap("#split-toggle");
    await other.waitForSelector("#split-preview");
    for (const [box, button] of [["#split-replace", "#split-preview"], ["#split-confirm", "#split-apply"]]) {
      await other.waitForFunction((id) => !document.querySelector(id).hidden, button, { timeout: 30000 });
      if (await other.isVisible(box)) await other.check(box);
      if (await other.isVisible("#split-reason")) await other.fill("#split-reason", "for the check");
      await other.tap(button);
    }
    await other.waitForFunction(() => /^Split applied/.test(document.getElementById("split-status").textContent), null, { timeout: 30000 }).catch(() => {});
    await idle(other);
    const applied = await other.textContent("#split-status");
    await to(other, "stages", "data");
    check(`${size.width} x ${size.height}: ... nor once another split is applied`, [/^Split applied/.test(applied) || applied, await said(other)], [true, null]);
    await other.context().close();
    // A message that comes after Stages was tapped, while its part of the page still loads.
    const slow = await opened("/?lv=4", size);
    let go;
    const held = new Promise((resolve) => (go = resolve));
    await slow.route("**/stages.js", async (route) => (await held, route.continue()));
    await slow.tap("#view-stages");
    await slow.setInputFiles("#analysis-open", { name: "none.json", mimeType: "application/json", buffer: Buffer.from("no") });
    await slow.waitForFunction(() => /^none\.json is not/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
    const before = await slow.evaluate(() => document.documentElement.dataset.view ?? "page");
    go();
    await at(slow, "data");
    await slow.waitForFunction(() => Boolean(document.getElementById("stage-title")));
    check("... and one written while the stages load for the first time is shown over them", [before, /^none\.json is not/.test((await said(slow)) ?? "")], ["page", true]);
    await slow.context().close();
  }
  // That message was the only one to say that the file is still to be opened.
  for (const size of SIZES) {
    const page = await opened("/?lv=4#stage=data", size);
    const file = join(root, "tools/fixtures/saved/v4-split-blind.json");
    const status = () => page.textContent("#split-status");
    await page.setInputFiles("#analysis-open", file);
    await page.waitForFunction(() => /now offers that split/.test(document.getElementById("file-status").textContent) && document.getElementById("split-apply")?.hidden === false, null, { timeout: 30000 });
    await page.evaluate(() => (location.hash = "stage=splits"));
    await at(page, "splits");
    await page.check("#split-replace");
    await page.tap("#split-see");
    await applySplitCard(page, { blind: true });
    const applied = [await said(page), await status(), await page.isVisible("#split-status")];
    const damaged = JSON.parse(readFileSync(file, "utf8"));
    damaged.settings.preprocess = "nonsense";
    await page.setInputFiles("#analysis-open", { name: "damaged.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(damaged)) });
    await page.waitForFunction(() => /^damaged\.json was not opened/.test(document.getElementById("file-status").textContent) && !document.body.dataset.busy, null, { timeout: 30000 });
    const refused = await status();
    await page.setInputFiles("#analysis-open", file);
    await page.waitForFunction(() => /^Opened v4-split-blind/.test(document.getElementById("file-status").textContent) && !document.body.dataset.busy, null, { timeout: 30000 });
    check(`${size.width} x ${size.height}: See the proposal, then applied: the card says that the file is still to be opened, until it is (not already when one is refused)`, [applied[0], refused === applied[1], / Now open v4-split-blind\.json again: the model saved in it is not on screen yet\.$/.test(applied[1]), applied[2], /^Split applied: .*lock a model\.$/.test(await status())], [null, true, true, true, true]);
    await openSpectra(page, join(root, "tools/fixtures/saved/made-up.csv"), "made-up.csv");
    check("... and nothing of the split of another study", await status(), "");
    await page.context().close();
  }
});

section("a reason stays as it was typed", async () => {
  const REASON = "odd one, see under Batches 7";
  const page = await opened("/?lv=4");
  await page.evaluate((reason) => {
    document.getElementById("exclude-id").value = "C3";
    document.getElementById("exclude-id-reason").value = reason;
    document.getElementById("exclude-id-button").click();
  }, REASON);
  await page.waitForFunction(() => document.querySelector("#curation-list .curation-reason"), null, { timeout: 30000 });
  await idle(page);
  await page.click("#curation-list .row-id");
  const typed = () => page.evaluate((reason) => ["curation-list", "selection-text", "curation-log"].map((id) => document.getElementById(id).textContent.includes(`“${reason}”`)), REASON);
  const before = await typed();
  await page.tap("#view-stages");
  await at(page, "data");
  await page.waitForFunction(() => Boolean(document.getElementById("stage-title")));
  const inStages = await typed();
  const other = REASON.replace("Batches", "Batches in stage 3 Splits");
  await page.evaluate((text) => (document.querySelector("#curation-list .curation-reason").firstChild.data = `“${text}”`), other);
  await page.tap("#view-page");
  await at(page, null);
  check("words like those of a place, in the list of exclusions, the selection and the log: the same in the other view, and in one page again", [before, inStages, await page.textContent("#curation-list .curation-reason")], [[true, true, true], [true, true, true], `“${other}”`]);
  await page.context().close();
});

section("a tap on Exclude beside Drag moves nothing", async () => {
  for (const query of ["/", "/#stage=model"]) {
    const page = await opened(query);
    // In no font: the choice made is no wider than the others.
    const wide = await page.evaluate(() => [...document.querySelectorAll(".segmented")].flatMap((row) => {
      const widths = () => [...row.querySelectorAll("label")].map((label) => label.getBoundingClientRect().width).join();
      const boxes = [...row.querySelectorAll("input")];
      const was = boxes.find((box) => box.checked);
      const seen = boxes.map((box) => ((box.checked = true), widths()));
      if (was) was.checked = true;
      return new Set(seen).size === 1 ? [] : [row.textContent.trim().replace(/\s+/g, " ")];
    }));
    check(`${query === "/" ? "one page" : "in stages"}: a row of choices is as wide whichever is chosen`, wide, []);
    const tried = [];
    const moved = [];
    for (const own of [false, true]) {
      if (own) await openSpectra(page, join(root, "tools/fixtures/saved/made-up.csv"), "made-up.csv");
      if (own && query !== "/") (await page.evaluate(() => (location.hash = "stage=model")), await at(page, "model"));
      // (Upright and on its side; beer also as wide as the other iPads and half a window.)
      for (const size of [...SIZES, ...(own ? [] : [507, 639, 694, 744, 820, 834, 1180, 1194, 1366].map((width) => ({ width, height: width > 1000 ? 768 : 1024 })))]) {
        await page.setViewportSize(size);
        const place = () => page.evaluate(() => ["drag-mode", "chart-spectra"].map((id) => document.getElementById(id).getBoundingClientRect().y + scrollY).join());
        const was = await place();
        const seen = [];
        for (const label of ["drag-exclude", "view-model", "view-raw", "drag-window"]) {
          await page.tap(`label[for="${label}"]`);
          await idle(page);
          seen.push((await place()) === was);
        }
        if (SIZES.includes(size)) tried.push(seen.every(Boolean));
        else if (!seen.every(Boolean)) moved.push(size.width);
      }
    }
    check(`${query === "/" ? "one page" : "in stages"}: beer and spectra of one's own, 1024 x 768 and 768 x 1024`, tried, [true, true, true, true]);
    check("... beer at nine other widths", moved, []);
    // Six ranges left out: as modelled the hint names them all, and is a line longer.
    for (let k = 1; k <= 6; k++) {
      await page.evaluate((n) => {
        const [from, to] = ["window-from", "window-to"].map((id) => Number(document.getElementById(id).value));
        const at = from + (n * (to - from)) / 8;
        for (const [id, value] of [["range-from", at], ["range-to", at + (to - from) / 25]]) document.getElementById(id).value = value.toFixed(1);
        document.getElementById("exclude-range-button").click();
      }, k);
      await page.waitForFunction((n) => globalThis.patworksPage.state().excludedRanges.length === n, k, { timeout: 30000 });
      await idle(page);
    }
    const lines = [];
    const still = [];
    for (const size of SIZES) {
      await page.setViewportSize(size);
      const seen = [];
      for (const label of ["view-model", "drag-exclude", "drag-window", "view-raw", "drag-exclude", "view-model"]) {
        await page.tap(`label[for="${label}"]`);
        await idle(page);
        seen.push(await page.evaluate(() => {
          const text = document.createRange();
          text.selectNodeContents(document.getElementById("spectra-hint"));
          return [document.getElementById("drag-mode").getBoundingClientRect().y + scrollY, text.getBoundingClientRect().height];
        }));
      }
      still.push(new Set(seen.map(([y]) => y)).size);
      lines.push(new Set(seen.map(([, height]) => height)).size > 1);
    }
    check("... and with six ranges left out, which the hint names as modelled (so that its height is not always the same)", [still, lines.includes(true)], [[1, 1], true]);
    await page.context().close();
  }
});

const suites = readdirSync(join(root, "tools")).filter((file) => /^check_.*\.mjs$/.test(file) && /launchBrowser\(\)/.test(readFileSync(join(root, "tools", file), "utf8")));
section("one run shows every failure, and only one without any is published", () => {
  // The workflow played through, with GitHub's rules: an `if` without a status function also asks for success(): of every step before
  // it, or of every job needed and those these need, where skipped is none. A job has its outputs also when it failed.
  const text = readFileSync(join(root, ".github/workflows/pages.yml"), "utf8").replace(/^\s*#.*\n/gm, "");
  const key = (block, indent, name) => new RegExp(`^ {${indent}}${name}: (.*?)(?: #.*)?$`, "m").exec(block)?.[1];
  const jobs = new Map(text.slice(text.indexOf("\njobs:\n") + 7).split(/^ {2}(?=[\w-]+:$)/m).filter((block) => block.trim()).map((block) => {
    const [head, steps] = block.split(/^ {4}steps:\n/m);
    return [/^[\w-]+/.exec(block)[0], {
      needs: (key(head, 4, "needs") ?? "").replace(/[[\]]/g, "").split(",").map((name) => name.trim()).filter(Boolean),
      when: key(head, 4, "if"),
      outputs: [...(/^ {4}outputs:\n((?: {6}.*\n)+)/m.exec(head)?.[1] ?? "").matchAll(/^ {6}([\w-]+): \$\{\{ (.*?) \}\}/gm)].map(([, name, of]) => [name, of]),
      steps: steps.split(/^ {6}- /m).slice(1).map((step) => `${" ".repeat(8)}${step}`).map((step) => ({ id: key(step, 8, "id"), when: key(step, 8, "if"), title: /node (tools\/check_\w+\.mjs.*)$/m.exec(step)?.[1] ?? key(step, 8, "name") ?? key(step, 8, "uses") })),
    }];
  }));
  const holds = (when, success, cancelled, values) => {
    const rule = (when ?? "success()").replace(/^\$\{\{ (.*) \}\}$/, "$1");
    const names = { success: () => success, failure: () => !success && !cancelled, always: () => true, cancelled: () => cancelled, github: { event_name: "push", ref: "refs/heads/main" }, ...values };
    const said = Boolean(new Function(...Object.keys(names), `return (${rule.replace(/needs\.([\w-]+)/g, 'needs["$1"]')});`)(...Object.values(names)));
    return said && (/\b(success|failure|always|cancelled)\(\)/.test(rule) || success);
  };
  /** What runs, and how it ends, when these steps fail ("job: title"), or when the run is cancelled at one of them. */
  const played = (failing, cancelledAt = null) => {
    const [ran, results] = [[], {}];
    let cancelled = false;
    const all = (name) => jobs.get(name).needs.flatMap((one) => [one, ...all(one)]);
    for (const [name, job] of jobs) {
      if (!holds(job.when, all(name).every((one) => results[one].result === "success"), cancelled, { needs: results })) {
        results[name] = { result: "skipped", outputs: {} };
        continue;
      }
      let fine = true;
      const steps = Object.fromEntries(job.steps.filter(({ id }) => id).map(({ id }) => [id, { outcome: "skipped" }]));
      for (const step of job.steps) {
        const here = `${name}: ${step.title}`;
        if (!holds(step.when, fine && !cancelled, cancelled, { steps, needs: results })) continue;
        ran.push(here);
        if (here === cancelledAt) cancelled = true;
        const ends = failing.includes(here) || here === cancelledAt ? "failure" : "success";
        if (ends === "failure") fine = false;
        if (step.id) steps[step.id].outcome = ends;
      }
      results[name] = { result: fine ? "success" : cancelled ? "cancelled" : "failure", outputs: Object.fromEntries(job.outputs.map(([output, of]) => [output, new Function("steps", `return ${of};`)(steps)])) };
    }
    return { ran, results };
  };
  const everything = [...jobs].flatMap(([name, { steps }]) => steps.map(({ title }) => `${name}: ${title}`));
  const published = ({ ran }) => ran.filter((step) => /^deploy: |upload-pages-artifact/.test(step));
  const good = played([]);
  check("nothing fails: every step of every job runs, and the page is published", [everything.length > 90, everything.filter((step) => !good.ran.includes(step)), published(good).length], [true, [], everything.filter((step) => /^deploy: |upload-pages-artifact/.test(step)).length]);
  const holdUp = everything.filter((step) => /^(test|webkit[\w-]*): /.test(step) && !/upload-pages-artifact/.test(step));
  check(`any of the ${holdUp.length} steps of the four jobs before it fails: nothing is published`, [holdUp.length > 80, jobs.get("deploy").needs, holdUp.filter((step) => played([step]).results.deploy.result !== "skipped")], [true, ["test", "webkit", "webkit-turns", "webkit-stages"], []]);
  check("... and when the run is cancelled at one of them, nor does another job begin", holdUp.filter((step) => { const { ran, results } = played([], step); return results.deploy.result !== "skipped" || (step.startsWith("test: ") && ran.some((other) => !other.startsWith("test: "))); }), []);
  const inPages = everything.filter((step) => suites.some((file) => step.includes(`tools/${file}`)));
  check(`one of the ${inPages.length} steps with a page suite fails, or all: the others run all the same, in Chromium and in WebKit`, [inPages.length > 20, inPages.filter((step) => inPages.some((other) => !played([step]).ran.includes(other))), inPages.filter((step) => !played(inPages).ran.includes(step))], [true, [], []]);
  check("... but not the upload of what is published, when the suite is one in Chromium", inPages.filter((step) => step.startsWith("test: ") && published(played([step])).length), []);
  // What was played holds only if a check that fails is a step that fails: none is let through, and nothing after a command takes its place.
  const letThrough = (workflow) => [
    ...(workflow.match(/continue-on-error:.*/g) ?? []),
    ...[...workflow.matchAll(/^ *(?:- )?(?:run: )?(.*\bnode (?:tools|examples)\/.*)$/gm)].map(([, command]) => command).filter((command) => !/^node [\w/]+\.mjs(?: --[\w-]+(?:=(?:"[^"]*"|[\w-]+))?| "[^"`]*")*$/.test(command)),
  ];
  const core = "        run: node tools/check_page_core.mjs\n";
  check("a check that fails is a step that fails: no step goes on after an error, and no command has another after it", [
    letThrough(text),
    [" || true", " | tee core.log", "; echo done"].map((more) => letThrough(text.replace(core, core.replace("\n", `${more}\n`))).length),
    letThrough(text.replace(core, `        continue-on-error: true\n${core}`)),
  ], [[], [1, 1, 1], ["continue-on-error: true"]]);
  const build = "test: Build the WebAssembly module";
  check("without a build no page suite runs, and no job in WebKit", [holdUp.includes(build), played([build]).ran.filter((step) => inPages.includes(step) || !step.startsWith("test: "))], [true, []]);
});

section("a suite whose browser stops answering ends", async () => {
  // In the workflow: each command that starts a browser has a step, and so a limit, of its own.
  const steps = readFileSync(join(root, ".github/workflows/pages.yml"), "utf8").split(/^ +- (?=name:|uses:)/m);
  const runs = steps.map((step) => ({ limit: Number(/^ +timeout-minutes: (\d+)/m.exec(step)?.[1] ?? 0), of: [...step.matchAll(/node tools\/(check_\w+\.mjs)/g)].map(([, file]) => file).filter((file) => suites.includes(file)) })).filter(({ of }) => of.length);
  check(`the workflow runs all ${suites.length} page suites, one to a step, each with a limit`, [suites.filter((file) => !runs.some(({ of }) => of.includes(file))), runs.filter(({ limit, of }) => !limit || of.length > 1).map(({ of }) => of.join())], [[], []]);
  // In WebKit, where they are slowest: twice what each took at most in eight runs of 24 December 2026, in seconds; and a job has the time of all its steps.
  const TOOK = { "check_page_core.mjs --browser=webkit": 429, "check_saved_analyses.mjs --browser=webkit": 189, "check_page_turns.mjs --browser=webkit": 495, "check_page_reopen.mjs --browser=webkit": 316, "check_recipe_page.mjs --browser=webkit": 421, "check_gaps_page.mjs --browser=webkit": 88 };
  const minutes = (text, indent) => Number(new RegExp(`^ {${indent}}timeout-minutes: (\\d+)`, "m").exec(text)?.[1] ?? 0);
  const jobs = readFileSync(join(root, ".github/workflows/pages.yml"), "utf8").split(/^ {2}(?=[\w-]+:$)/m).filter((job) => job.startsWith("webkit"));
  const inWebKit = jobs.flatMap((job) => job.split(/^ {6}- /m).slice(1)).map((step) => [/node tools\/(.*)$/m.exec(step)?.[1], 60 * minutes(step, 8)]).filter(([run]) => run);
  check("... in WebKit twice what it took at most, and the job as long as all of its steps", [Object.entries(TOOK).filter(([run, took]) => !(new Map(inWebKit).get(run) >= 2 * took)), jobs.map((job) => minutes(job, 4) >= job.split(/^ {6}- /m).slice(1).reduce((sum, step) => sum + minutes(step, 8), 0))], [[], [true, true, true]]);
  // Everywhere: a new size that is never answered is a failure, not a wait without end.
  check("a new size that the browser never answers fails, and says so", await answers(new Promise(() => {}), 50).then(() => "came", (error) => error.message), "The browser stopped answering (0.05 s for a new size of the window). Run the suite again.");
  // ... and the suite starts once more, whole; it does not go on, and a second time it fails, as any other error does.
  const played = (body) => {
    const file = join(mkdtempSync(join(tmpdir(), "hang-")), "suite.mjs");
    writeFileSync(file, `import { answers } from ${JSON.stringify(new URL("page_browser.mjs", import.meta.url).href)};\nconsole.log("starts");\n${body}\nconsole.log("ends");\n`);
    const { status, stdout } = spawnSync(process.execPath, [file], { encoding: "utf8", env: { ...process.env, PAGE_ONCE_MORE: "" } });
    return [status, stdout.split("\n").filter((line) => /^(starts|ends|The browser stopped)/.test(line)).map((line) => line.split(" ").slice(0, 3).join(" "))];
  };
  const hangs = "await answers(new Promise(() => {}), 50);";
  check("a suite whose browser hangs runs once more from the start, and passes only if that does", [played(`if (!process.env.PAGE_ONCE_MORE) ${hangs}`), played(hangs), played('throw new Error("another");')], [[0, ["starts", "The browser stopped", "starts", "ends"]], [1, ["starts", "The browser stopped", "starts"]], [1, ["starts"]]]);
});

section("a page made out of date by another tab", async () => {
  for (const stage of [null, "model"]) await outOfDate(stage);
});
async function outOfDate(stage) {
  const page = stage ? await openedAt(stage, { width: 768, height: 1024 }, "/?lv=4&blind=1") : await opened("/?lv=4&blind=1");
  const view = stage ? "in stages: " : "";
  const other = await page.context().newPage();
  await other.goto(`${origin}/sw.js`);
  const schema = Number(/RECORD_SCHEMA = (\d+);/.exec(readFileSync(join(web, "records.js"), "utf8"))[1]) + 1;
  await other.evaluate((next) => new BroadcastChannel("patworks-online").postMessage({ type: "build", schema: next }), schema);
  await page.locator("#outdated").waitFor({ timeout: 10000 });
  const stopped = () => page.evaluate(() => Object.fromEntries(["outdated-reload", "analysis-save", "controls", "exclude-id-button", "selection-clear", "blind", "chart-spectra", "checks-panel", "script-run", "code-panel", "split-toggle", "spectra-open", "analysis-open"].map((id) => [id, Boolean(document.getElementById(id).closest("[inert]"))])));
  const free = await stopped();
  check(`${view}everything is stopped but Reload and Save analysis`, Object.keys(free).filter((id) => !free[id]), ["outdated-reload", "analysis-save"]);
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 10000 }), page.tap("#analysis-save")]);
  if (stage) {
    await page.tap("#open-code"); // (to copy what is there)
    await at(page, "code");
    check("... the bar says it and does not offer Lock…, the list still works, and the bar's words lead to Reload", await page.evaluate(() => [document.getElementById("bar-message").textContent, document.getElementById("bar-lock").checkVisibility(), document.getElementById("code-panel").open]), ["Updated in another tab", false, true]);
    await page.goBack();
    await at(page, stage);
    await page.evaluate(() => scrollTo(0, 2000));
    await page.tap("#bar-message");
    await page.waitForTimeout(100);
  }
  await loadedAll(page); // (the page leaves itself here)
  await Promise.all([page.waitForEvent("load", { timeout: 30000 }), page.tap("#outdated-reload")]);
  await page.waitForFunction(() => globalThis.patworksPage?.numbers(), null, { timeout: 60000 });
  check(`${view}a tap on each is its click: the file is saved, and the page is loaded again`, [/\.json$/.test(download.suggestedFilename()), await page.isVisible("#outdated")], [true, false]);
  await page.context().close();
}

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
    // Each stage, measured one after the other. The split card is left out: its own controls can still move when its picture is drawn again.
    ["in stages, all of them", "/#stage=data", async () => {}, CHANGES, { stages: STAGES, leave: "#split-card", widths: [375, 507, 768, 1024, 1194] }],
    ["in stages, classes (PLS-DA)", "/#stage=data", asClasses, forClasses, { stages: STAGES.filter((id) => !["splits", "compare", "transfer"].includes(id)), widths: [768, 1024] }],
    ["in stages, blind, with the results of two checks", "/?blind=1#stage=data", async (page) => {
      for (const id of ["ipls", "grid"]) await run(page, id);
    }, changes, { stages: ["model", "select", "compare", "validate"], leave: "#split-card" }],
  ];
  for (const [name, query, prepare, list, how] of cases) {
    const page = await opened(query, { late: Boolean(how?.stages) });
    await page.evaluate(() => ["curation-form-panel", "checks-panel", "transfer-panel"].forEach((id) => (document.getElementById(id).open = true)));
    await page.waitForFunction(() => /^Checks the model/.test(document.getElementById("checks-model").textContent) && /^Transfers the model/.test(document.getElementById("transfer-model").textContent), null, { timeout: 60000 });
    await prepare(page);
    await idle(page);
    const moved = await movedByResults(page, { changes: list, widths: name.startsWith("classes") ? [375, 768, 1024] : [768, 1024], wide: [1024], ...how }); // (the long text of the classes wraps where the page is narrow)
    check(`${name}: ${list.length} changes, at ${how?.widths?.length ?? "768 x 1024 and 1024 x 768"}${how?.widths ? " widths" : ""}, also with wider letters`, [moved.length, moved.slice(0, 5)], [0, []]);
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
