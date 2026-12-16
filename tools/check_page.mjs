#!/usr/bin/env node
// Open the page in headless Chromium and check that it shows the reference
// numbers, reacts to the controls, logs no error and requests nothing but its
// own files. Needs Playwright with a Chromium build (not a project dependency);
// with a global install, point Node at it:
//
//   NODE_PATH=$(npm root -g) node tools/check_page.mjs
//
// Serves web/ itself on a free local port.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");

const root = fileURLToPath(new URL("..", import.meta.url));
const web = join(root, "web");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, "http://x").pathname));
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

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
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
await page.click('label[for="preprocess-none"]');
await page.click('button.preset[data-from="400"][data-to="2250"]');
check("raw, 400-2250 nm, venetian blinds", await tiles(), expected("raw, 400-2250 nm"));

// Drag across the spectra: the window inputs follow and the model is refitted.
const spectra = await page.locator("#chart-spectra").boundingBox();
await page.mouse.move(spectra.x + spectra.width * 0.3, spectra.y + 100);
await page.mouse.down();
await page.mouse.move(spectra.x + spectra.width * 0.5, spectra.y + 120, { steps: 5 });
await page.mouse.up();
const from = Number(await page.inputValue("#window-from"));
const to = Number(await page.inputValue("#window-to"));
check("dragging selects a window inside 400-2250 nm", from > 400 && to < 2250 && to > from, true);

// Hovering a spectrum names the beer.
await page.mouse.move(spectra.x + spectra.width * 0.45, spectra.y + spectra.height * 0.5);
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
  await ipad.locator(`#chart-${chart}`).scrollIntoViewIfNeeded();
  const point = await ipad.evaluate(([c, s, i]) => globalThis.patworksPage.point(c, s, i), [chart, set, index]);
  await ipad.touchscreen.tap(point.x, point.y);
  return ipad.evaluate(() => globalThis.patworksPage.state().selected);
};
check("iPad: tapping T1 in the residual plot selects it", await tapAt("residuals", "test", 0), { set: "test", index: 0 });
check("iPad: the selection names T1's source row", /Test beer T1 \(test source row 1\)/.test(await ipad.textContent("#selection-text")), true);
check("iPad: tapping T1 again clears the selection", await tapAt("residuals", "test", 0), null);
check("iPad: tapping calibration beer C7 in predicted vs measured", await tapAt("predicted", "cal", 6), { set: "cal", index: 6 });
check("iPad: tapping a spectrum selects that beer", await tapAt("spectra", "test", 4), { set: "test", index: 4 });
check("iPad: tapping a PCA score selects that beer", await tapAt("scores", "cal", 11), { set: "cal", index: 11 });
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
check("iPad: the CSV starts with its header, then 40 + 20 beers; T2's share", [csv.length, csv[0].split(",").length, csv[0].split(",")[0], Number(t2[8]).toFixed(4)], [61, 9, "id", "0.3604"]);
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
  await blind.locator(`#chart-${chart}`).scrollIntoViewIfNeeded();
  const point = await blind.evaluate(([c, s, i]) => globalThis.patworksPage.point(c, s, i), [chart, set, index]);
  await blind.touchscreen.tap(point.x, point.y);
  return blind.evaluate(() => globalThis.patworksPage.state().selected?.set ?? null);
};
check("blind: tapping where T1's residual would be does not select a test beer", (await tapBlind("residuals", "test", 0)) === "test", false);
await blind.locator("#reveal").tap();
check("blind: Lock and show test results reveals RMSEP", await blind.textContent("#tile-rmsep"), "0.792");
check("blind: the lock is logged with its model", /SNV, 400–2250 nm, 4 LV, venetian blinds \(5 folds\): locked/.test(await blind.textContent("#blind-status")), true);
await blind.selectOption("#lv", "7");
check("blind: a model seen after locking is logged too", /7 LV, venetian blinds \(5 folds\): seen after locking/.test(await blind.textContent("#blind-status")), true);
await blind.locator("#reblind").tap();
check("blind: Blind again hides the outcomes and keeps the log", [await blind.textContent("#tile-rmsep"), (await blind.$$("#blind-status li")).length], ["hidden", 2]);
await blind.reload();
await blind.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–");
check("blind: the log survives a reload", (await blind.$$("#blind-status li")).length, 2);
await blind.locator("summary", { hasText: "test set predictions" }).tap();
const [blindDownload] = await Promise.all([blind.waitForEvent("download"), blind.locator("#download-csv").tap()]);
const blindCsv = (await readFile(await blindDownload.path(), "utf8")).trim().split("\n");
const blindT2 = blindCsv.find((line) => line.startsWith("T2,")).split(",");
check("blind: the CSV leaves test references, residuals and shares empty", [blindT2[4], blindT2[7], blindT2[8], blindDownload.suggestedFilename().includes("-blind")], ["", "", "", true]);
await blindContext.close();

// A file that fails to load must not leave a page stuck at "Starting".
const broken = await browser.newPage();
await broken.route("**/pkg/patworks_wasm.js", (route) => route.fulfill({ status: 404, body: "" }));
await broken.goto(origin);
await broken.waitForSelector("#error:not([hidden])", { timeout: 25000 });
check("a missing module shows a diagnostic", /could not start/.test(await broken.textContent("#error")), true);
await broken.close();

check("console errors", errors, []);
check("requests to other hosts", foreign, []);
await browser.close();
server.close();
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("Page checks passed.");
