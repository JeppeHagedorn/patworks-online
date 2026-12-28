// The browser the page checks run in, and the server they load the page from.
//
//   node tools/check_page_core.mjs --browser=webkit
//   PAGE_BROWSER=webkit node tools/check_page_core.mjs
//
// chromium (the default), webkit or firefox, each as Playwright builds it.
// Playwright's WebKit on Linux is an engine build of its own: it is not
// Safari, and says nothing about an iPad's fonts, keyboard, downloads,
// Files app or memory. What passes there still has to be tried on an iPad.
//
//   node tools/check_page_core.mjs --font="DejaVu Sans"
//   PAGE_FONT="DejaVu Sans" node tools/check_page_core.mjs
//
// The page as another machine shows it, whose own font is this one: system-ui,
// sans-serif and what else --font in style.css names give this installed font,
// for this browser only. What fits in the font of one machine need not fit in
// that of another; DejaVu Sans, on many Linux machines, is wider than most.

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { inStages, openInStages } from "./page_stages.mjs";
import { underHeader } from "./presses.mjs";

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
 * found: Chromium takes the size and answers nothing from then on, while its page uses no processor. A suite that it ends is run
 * once more, whole and in a new browser (below); a second time it fails.
 */
export function answers(size, ms = 120000) {
  let timer;
  const late = new Promise((_, fail) => (timer = setTimeout(() => fail(Object.assign(new Error(`The browser stopped answering (${ms / 1000} s for a new size of the window). Run the suite again.`), { browserHangs: true })), ms)));
  return Promise.race([size, late]).finally(() => clearTimeout(timer));
}

process.on("uncaughtException", (error) => {
  if (!error?.browserHangs || process.env.PAGE_ONCE_MORE) {
    console.error(error);
    process.exit(1);
  }
  console.log(`\n${error.message.replace(" Run the suite again.", "")} From the start, in a new browser:\n`);
  spawn(process.execPath, process.argv.slice(1), { stdio: "inherit", env: { ...process.env, PAGE_ONCE_MORE: "1" } }).on("exit", (code) => process.exit(code ?? 1));
});

const font = process.argv.find((arg) => arg.startsWith("--font="))?.slice("--font=".length) ?? process.env.PAGE_FONT ?? "";
const matched = (family) => {
  try {
    return execFileSync("fc-match", ["-f", "%{family[0]}", family], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null; // (no fontconfig)
  }
};
/** The names of the page's own font (--font in style.css), as `system-ui, -apple-system, "Segoe UI", …`. */
const PAGE_FONTS = /^ *--font: (.*);$/m.exec(readFileSync(join(web, "style.css"), "utf8"))[1];

/** The environment of a browser on a machine whose font is `family`: a fontconfig file of its own, in a folder that goes with this process. */
function withFont(family) {
  if (matched(family) !== family) throw new Error(`The font ${JSON.stringify(family)} is not installed here: fontconfig gives ${JSON.stringify(matched(family))}.`);
  const folder = mkdtempSync(join(tmpdir(), "page-font-"));
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
  const xml = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  const rules = PAGE_FONTS.split(",").map((name) => name.trim().replaceAll('"', "")).map((name) => `<match target="pattern"><test qual="any" name="family"><string>${xml(name)}</string></test><edit name="family" mode="prepend_first" binding="strong"><string>${xml(family)}</string></edit></match>`);
  writeFileSync(join(folder, "fonts.conf"), `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n<include>/etc/fonts/fonts.conf</include>\n${rules.join("\n")}\n</fontconfig>\n`);
  return { ...process.env, FONTCONFIG_FILE: join(folder, "fonts.conf") };
}

/**
 * In the page: what is watched for its size changed again in the frame that told of it. WebKit reports that as an error of the
 * page; Chromium only tells the page itself. Here it is thrown once more, for the checks that want no page to log an error, with
 * what changed (the size it was told, and has now) and what was told last.
 */
function asError() {
  const Own = globalThis.ResizeObserver;
  const told = new Map();
  const last = [];
  const nameOf = (element) => element.id || element.className || element.localName;
  const size = (element) => {
    if (!element.getClientRects().length) return "not shown";
    const { width, height } = getComputedStyle(element);
    return `${parseFloat(width)} x ${parseFloat(height)}`;
  };
  globalThis.ResizeObserver = class extends Own {
    constructor(tell) {
      super((entries, observer) => {
        for (const { target } of entries) {
          told.set(target, size(target));
          last.push(`${Math.round(performance.now())} ms ${nameOf(target)} ${told.get(target)}`);
        }
        last.splice(0, last.length - 12);
        for (const element of told.keys()) if (!element.isConnected) told.delete(element); // (what left the page is to be freed: check_figures_page.mjs measures that)
        tell(entries, observer);
      });
    }
  };
  addEventListener("error", ({ message }) => {
    if (!message.startsWith("ResizeObserver loop")) return;
    const changed = [...told].filter(([element, before]) => size(element) !== before).map(([element, before]) => `${nameOf(element)}: ${before}, now ${size(element)}`);
    const seen = `changed: ${changed.join("; ") || "nothing"}. Told last: ${last.join(", ")}. Now ${Math.round(performance.now())} ms, window ${innerWidth} x ${innerHeight}, page ${document.documentElement.clientWidth} x ${document.documentElement.scrollHeight}, ${location.search}${location.hash}`;
    setTimeout(() => { throw new Error(`Sizes that changed again: ${seen}`); });
  });
}

/**
 * Start the browser asked for, with the font asked for; with --view=stages every page of the app opens in stages (page_stages.mjs).
 * `bars`: with scroll bars that take their width from the page, as most computers have them, and Playwright's WebKit. (Playwright
 * hides Chromium's; an iPad draws its own over the page.)
 */
export async function launchBrowser({ bars = false } = {}) {
  const playwright = createRequire(import.meta.url)("playwright");
  const browser = await playwright[browserName].launch({ ...(font && { env: withFont(font) }), ...(bars && browserName === "chromium" && { ignoreDefaultArgs: ["--hide-scrollbars"] }) });
  if (font) {
    // Is it what the page's letters are drawn in?
    const page = await browser.newPage();
    const widths = await page.evaluate(([own, asked]) => [own, `"${asked}"`].map((family) => {
      const text = Object.assign(document.createElement("span"), { textContent: "4 Preprocess, 7 Compare: Wellenlänge 1680 nm" });
      text.style.cssText = `position: absolute; white-space: nowrap; font: 600 40px ${family}`;
      document.body.append(text);
      return text.getBoundingClientRect().width;
    }), [PAGE_FONTS, font]);
    await page.close();
    if (widths[0] !== widths[1]) throw new Error(`The page is not in ${font}: a line is ${widths[0]} px wide, and ${widths[1]} in that font.`);
  }
  console.log(`     (letters: ${font || matched("system-ui") || "not known"})`);
  if (browserName !== "chromium") console.log(`     (${browserName} ${browser.version()}, as Playwright builds it for ${process.platform}${browserName === "webkit" ? "; not Safari" : ""})`);
  if (inStages) openInStages(browser);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...options) => {
    const context = await newContext(...options);
    await context.addInitScript(asError);
    context.on("page", (page) => {
      const resize = page.setViewportSize.bind(page);
      page.setViewportSize = async (size) => {
        await answers(resize(size));
        await underHeader(page); // (before the next frame, which no person sees, what stands beside the page would still move)
      };
    });
    return context;
  };
  return browser;
}

/**
 * Before `page` is left by goto() or reload(), let it finish what it loads. Its first result is computed on the page, while its
 * worker and the engine still load; to leave it then breaks those loads off, and WebKit reports each as an error of the page
 * ("Fetch API cannot load … due to access control checks"). For the checks that want no page to log an error.
 */
export function leftLoaded(page) {
  for (const how of ["goto", "reload"]) {
    const leave = page[how].bind(page);
    page[how] = async (...given) => {
      if (page.url() !== "about:blank") await loadedAll(page);
      return leave(...given);
    };
  }
  return page;
}

/** All that `page` loads has come, its worker's files too. */
export async function loadedAll(page) {
  await page.waitForFunction(() => !document.querySelector('script[src="app.js"]') || globalThis.patworksPage?.engine().worker, null, { timeout: 60000 });
  await page.waitForLoadState("networkidle");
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
