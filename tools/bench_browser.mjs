#!/usr/bin/env node
// Run web/bench.html in headless Chromium (the pre-installed Playwright) and
// save what the page reports: WebAssembly timings in a real browser engine.
//
//   node tools/bench_browser.mjs [--large] [--out bench/results/wasm-chromium.json]

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import os from "node:os";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = fileURLToPath(new URL("../web", import.meta.url));
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".png": "image/png" };
const args = process.argv.slice(2);
const large = args.includes("--large");
const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : null;

const server = createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, "http://x").pathname));
  try {
    const body = await readFile(join(web, path === "/" ? "bench.html" : path));
    response.writeHead(200, { "content-type": types[extname(path)] ?? "text/html" }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/bench.html`);
  if (large) await page.check("#large");
  await page.click("#run");
  await page.waitForFunction(() => !document.getElementById("copy").disabled || /^Failed/.test(document.getElementById("status").textContent), null, {
    timeout: 30 * 60 * 1000,
    polling: 1000,
  });
  const text = await page.textContent("#json");
  if (!text) throw new Error(`benchmark page failed: ${await page.textContent("#status")} ${errors.join("; ")}`);
  const result = JSON.parse(text);
  result.runner = "wasm-chromium";
  result.environment = { ...result.environment, browser: `Chromium ${browser.version()}`, cpu: os.cpus()[0].model };
  for (const row of result.results) {
    console.log(row.workload.padEnd(12), Object.entries(row.timings).map(([op, t]) => `${op} ${t ? t.median.toFixed(2) : "skipped"}`).join("  "));
  }
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
    console.log(`wrote ${out}`);
  }
} finally {
  await browser.close();
  server.close();
}
