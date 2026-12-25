// The browser the page checks run in, and the server they load the page from.
//
//   node tools/check_page_core.mjs --browser=webkit
//   PAGE_BROWSER=webkit node tools/check_page_core.mjs
//
// chromium (the default), webkit or firefox, each as Playwright builds it.
// Playwright's WebKit on Linux is an engine build of its own: it is not
// Safari, and says nothing about an iPad's fonts, keyboard, downloads,
// Files app or memory. What passes there still has to be tried on an iPad.

import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { inStages, openInStages } from "./page_stages.mjs";

export const root = fileURLToPath(new URL("..", import.meta.url));
export const web = join(root, "web");
const BROWSERS = ["chromium", "webkit", "firefox"];
const asked = process.argv.find((arg) => arg.startsWith("--browser="))?.slice("--browser=".length) ?? process.env.PAGE_BROWSER ?? "";
export const browserName = asked || "chromium";
if (!BROWSERS.includes(browserName)) {
  console.error(`Unknown browser ${JSON.stringify(browserName)}: choose ${BROWSERS.join(", ")}.`);
  process.exit(2);
}

/**
 * What a new size of the window brings, or an error after `ms`. Playwright waits for it without a limit. Seen twice, and not
 * found: Chromium takes the size and answers nothing from then on, while its page uses no processor.
 */
export function answers(size, ms = 120000) {
  let timer;
  const late = new Promise((_, fail) => (timer = setTimeout(() => fail(new Error(`The browser stopped answering (${ms / 1000} s for a new size of the window). Run the suite again.`)), ms)));
  return Promise.race([size, late]).finally(() => clearTimeout(timer));
}

/** Start the browser asked for; with --view=stages every page of the app opens in stages (page_stages.mjs). */
export async function launchBrowser() {
  const playwright = createRequire(import.meta.url)("playwright");
  const browser = await playwright[browserName].launch();
  if (browserName !== "chromium") console.log(`     (${browserName} ${browser.version()}, as Playwright builds it for ${process.platform}${browserName === "webkit" ? "; not Safari" : ""})`);
  if (inStages) openInStages(browser);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...options) => {
    const context = await newContext(...options);
    context.on("page", (page) => {
      const resize = page.setViewportSize.bind(page);
      page.setViewportSize = (size) => answers(resize(size));
    });
    return context;
  };
  return browser;
}

export const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
};

/**
 * Serve web/ (or, with `commit`, web/ as that commit has it, from git) on a
 * free local port: { origin, close }. `fieldSizing: false` serves the style
 * sheets so that the browser does not know CSS field-sizing, as Safari before
 * 26.2: the @supports not branches apply. `versions`: use(commit) serves
 * another revision from then on (null: web/ as it is) at the same address, so
 * with the storage a browser has there; nothing is kept by the browser.
 */
export async function servePage({ commit = null, fieldSizing = true, versions = false } = {}) {
  let served = commit;
  const read = (path) => (served ? execFileSync("git", ["show", `${served}:web/${path}`], { cwd: root, maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] }) : readFile(join(web, path)));
  const server = createServer(async (request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, "http://x").pathname)).replace(/^\/+/, "") || "index.html";
    try {
      let body = await read(path);
      if (!fieldSizing && path.endsWith(".css")) body = body.toString().replaceAll("field-sizing", "unknown-field-sizing");
      response.writeHead(200, { "content-type": types[extname(path)] ?? "text/plain", ...(versions ? { "cache-control": "no-store" } : {}) }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    use: (next) => (served = next),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
