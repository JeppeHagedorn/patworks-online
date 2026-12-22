#!/usr/bin/env node
// Run every recipe in docs/SCRIPT_RECIPES.md in the page's Script cell
// (headless Chromium, iPad emulation) and check that it finishes without an
// error and that its output matches each `<!-- expect: regex -->` line above
// its code block. Needs Playwright with a Chromium build (not a project
// dependency); with a global install:
//
//   NODE_PATH=$(npm root -g) node tools/check_recipes.mjs
//
// Serves web/ itself on a free local port, as check_page.mjs does.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./page_browser.mjs";

const { devices } = createRequire(import.meta.url)("playwright");
const root = fileURLToPath(new URL("..", import.meta.url));
const web = join(root, "web");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".png": "image/png", ".webmanifest": "application/manifest+json" };

// Recipes: a "## " heading, then expect lines, then one ```js block.
const markdown = readFileSync(join(root, "docs/SCRIPT_RECIPES.md"), "utf8");
const recipes = markdown.split(/^## /m).slice(1).map((section) => ({
  title: section.split("\n", 1)[0].trim(),
  expect: [...section.matchAll(/^<!-- expect: (.+) -->$/gm)].map((m) => new RegExp(m[1])),
  code: (section.match(/^```js\n([\s\S]*?)^```$/m) ?? [])[1],
}));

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

let failures = 0;
const browser = await launchBrowser();
try {
  if (recipes.length === 0) throw new Error("no recipes found in docs/SCRIPT_RECIPES.md");
  for (const recipe of recipes) {
    const problems = [];
    if (!recipe.code) problems.push("no ```js block");
    if (recipe.expect.length === 0) problems.push("no expect line");
    let output = "";
    if (recipe.code) {
      const context = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
      const page = await context.newPage();
      page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
      page.on("console", (message) => message.type() === "error" && problems.push(`console error: ${message.text()}`));
      page.on("request", (request) => request.url().startsWith(origin) || problems.push(`foreign request: ${request.url()}`));
      await page.goto(`${origin}/`);
      await page.waitForFunction(() => document.getElementById("tile-rmsep").textContent !== "–");
      await page.fill("#script", recipe.code);
      await page.locator("#script-run").tap();
      await page.waitForFunction(() => /^(Done|Stopped)/.test(document.getElementById("script-status").textContent), null, { timeout: 120000 });
      const status = await page.textContent("#script-status");
      if (!/^Done/.test(status)) problems.push(`status: ${status}`);
      const errors = await page.locator("#script-output pre.error").allTextContents();
      problems.push(...errors.map((e) => `script error: ${e}`));
      output = (await page.locator("#script-output pre").allTextContents()).join("\n");
      for (const pattern of recipe.expect) if (!pattern.test(output)) problems.push(`output does not match /${pattern.source}/`);
      await context.close();
    }
    if (problems.length) failures++;
    console.log(`${problems.length ? "FAIL" : "ok  "} ${recipe.title}${problems.length ? `\n     ${problems.join("\n     ")}\n     output:\n${output.replace(/^/gm, "       ")}` : ""}`);
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `\n${failures} of ${recipes.length} recipes failed` : `\nall ${recipes.length} recipes ran and matched`);
process.exit(failures ? 1 : 0);
