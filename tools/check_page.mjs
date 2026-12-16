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
check("hovering a spectrum shows its beer and extract", /beer \d+.*% Plato/.test(tip), true);

check("console errors", errors, []);
check("requests to other hosts", foreign, []);
await browser.close();
server.close();
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("Page checks passed.");
