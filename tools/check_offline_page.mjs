#!/usr/bin/env node
// The offline copy while a new version arrives, in Chromium with a real
// server whose files change, wait and fail: the page and worker of protocol 17
// (commit 563156d) are open, then web/ as it is now is published, then a
// version after that. The caches are watched all the time from a page beside
// them, and after each order the server is gone and the page must start.
// (tools/check_offline.mjs runs many more orders, without a browser.)
//
//   NODE_PATH=$(npm root -g) node tools/check_offline_page.mjs
//   ... --worker17     # the new versions with sw.js as it was: what failed then
//
// The orders of a worker that is held or stopped use Chromium's own ways to
// do it, so this check runs in Chromium only.

import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { launchBrowser, root, types } from "./page_browser.mjs";
import { filesOf, stampedBuild, stampedWorker } from "./stamp_build.mjs";

const COMMIT = "563156d";
const as17 = process.argv.includes("--worker17");
const git = (...args) => execFileSync("git", args, { cwd: root, maxBuffer: 1 << 27 });
const sw17 = git("show", `${COMMIT}:web/sw.js`);

/** A version of the site: every script, style sheet and page says which one it is of. */
function versionOf(files, tag, { stamped = true } = {}) {
  const marked = new Map(
    [...files].map(([path, bytes]) => {
      const say = path.startsWith("pkg/") ? "" : /\.(?:js|css)$/.test(path) ? `\n/* version ${tag} */\n` : path.endsWith(".html") ? `\n<!-- version ${tag} -->\n` : "";
      return [path, say ? Buffer.concat([bytes, Buffer.from(say)]) : bytes];
    }),
  );
  if (stamped) marked.set("pkg/build.json", Buffer.from(stampedBuild(marked)));
  if (stamped && !as17) marked.set("sw.js", Buffer.from(stampedWorker(marked.get("sw.js").toString())));
  return { tag, files: marked };
}
const before = new Map(git("ls-tree", "-r", "--name-only", `${COMMIT}:web`).toString().trim().split("\n").map((path) => [path, git("show", `${COMMIT}:web/${path}`)]));
const today = filesOf(join(root, "web"));
if (as17) today.set("sw.js", sw17);
const A = versionOf(before, "A", { stamped: false });
const B = versionOf(today, "B");
const C = versionOf(today, "C");
/** A version with the next protocol number; `renamed`: [a listed file, its name from now on]. */
function nextProtocol(tag, renamed) {
  const files = new Map(today);
  const edit = (path, from, to) => {
    const text = files.get(path).toString();
    if (text.split(from).length !== 2) throw new Error(`web/${path} no longer has ${from} once: change tools/check_offline_page.mjs with it.`);
    files.set(path, Buffer.from(text.replace(from, to)));
  };
  const number = Number(/const PROTOCOL = (\d+);/.exec(today.get("sw.js"))[1]);
  edit("sw.js", `const PROTOCOL = ${number};`, `const PROTOCOL = ${number + 1};`);
  for (const path of ["app.js", "monitor.js"]) edit(path, `const OFFLINE_PROTOCOL = ${number};`, `const OFFLINE_PROTOCOL = ${number + 1};`);
  if (renamed) {
    edit("sw.js", `"${renamed[0]}"`, `"${renamed[1]}"`);
    files.set(renamed[1], files.get(renamed[0]));
    files.delete(renamed[0]);
  }
  return versionOf(files, tag);
}

let failures = 0;
const check = (what, actual, wanted) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: got ${JSON.stringify(actual)}, want ${JSON.stringify(wanted)}`}`);
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(what, test, ms = 60000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await test()) return true;
  throw new Error(`${what}: not within ${ms / 1000} s`);
}

const browser = await launchBrowser();

/** One order: a site with `first` published and open once, `run` it, then what is left. */
async function order(what, first, run) {
  const site = { version: first, held: new Map(), failing: new Set(), failed: 0, slow: 0, gone: false, moved: null, cacheControl: "max-age=0" };
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, "http://x").pathname;
    if (path === "/watch.html") return response.writeHead(200, { "content-type": "text/html" }).end("<!DOCTYPE html><title>watch</title>");
    if (!path.startsWith("/pw/")) return response.writeHead(404).end();
    const file = path.slice(4) || "index.html";
    if (site.slow) await sleep(site.slow * Math.random());
    if (site.held.has(file)) await new Promise((go) => site.held.get(file).push(go));
    if (site.gone) return request.socket.destroy();
    if (site.moved) return response.writeHead(301, { location: site.moved + request.url.slice(3), "access-control-allow-origin": "*", "cache-control": "no-store" }).end(); // (a browser remembers a 301, and here the site comes back)
    if (site.failing.has(file)) site.failed++;
    const body = site.failing.has(file) ? null : site.version.files.get(file);
    if (!body) return response.writeHead(site.failing.has(file) ? 503 : 404).end();
    response.writeHead(200, { "content-type": types[extname(file)] ?? "text/plain", "cache-control": site.cacheControl }).end(body);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  const watch = await context.newPage();
  await watch.goto(`${origin}/watch.html`);
  const workers = await context.newCDPSession(watch);
  await workers.send("ServiceWorker.enable");
  const errors = [];
  const t = {
    site,
    context,
    watch,
    hold: (file) => site.held.set(file, []),
    arrived: (file) => until(`${file} asked for`, () => site.held.get(file).length > 0),
    release: (file) => {
      const waiting = site.held.get(file) ?? [];
      site.held.delete(file);
      waiting.forEach((go) => go());
    },
    open: async (path = "", init = null) => {
      const page = await context.newPage();
      if (init) await page.addInitScript(init);
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${origin}/pw/${path}`);
      return page;
    },
    started: (page, ms = 60000) => page.waitForFunction(() => /\d/.test(document.getElementById("tile-rmsep")?.textContent ?? ""), null, { timeout: ms }),
    says: (page, pattern, ms = 60000) =>
      page.waitForFunction((source) => new RegExp(source).test(document.getElementById("offline-status").textContent), pattern.source, { timeout: ms }).catch(async () => {
        throw new Error(`not ${pattern} within ${ms / 1000} s, but ${JSON.stringify(await page.textContent("#offline-status"))}`);
      }),
    /** The registration's workers and, of the active one, the version it says it is. */
    state: () =>
      watch.evaluate(async () => {
        const r = await navigator.serviceWorker.getRegistration("/pw/");
        return { installing: Boolean(r?.installing), waiting: Boolean(r?.waiting), active: r?.active?.state ?? null };
      }),
    update: () => watch.evaluate(async () => void (await navigator.serviceWorker.getRegistration("/pw/")).update().catch(() => {})),
    workers,
    stopWorkers: () => workers.send("ServiceWorker.stopAllWorkers"),
    /**
     * No worker installs or waits. Rarely (1 of 12 here, under load) Chromium leaves an installed worker waiting although
     * nothing holds it, until the active one stops for want of work; that takes 30 s by itself, and never comes while
     * Playwright is attached to the workers. So they are stopped here if it takes long: a stopped worker loses nothing.
     */
    settled: async () => {
      const done = async () => JSON.stringify(await t.state()) === '{"installing":false,"waiting":false,"active":"activated"}';
      const since = Date.now();
      let waited = 0;
      await until("the new worker active", async () => {
        if (await done()) return true;
        waited = (await t.state()).waiting ? waited || Date.now() : 0;
        if (waited && Date.now() - waited > 5000) {
          console.log(`     (the new worker still waits after ${Math.round((Date.now() - since) / 1000)} s; the workers are stopped)`);
          await t.stopWorkers();
          waited = 0;
        }
        return false;
      });
    },
    /** A copy of version `tag` is complete, then no worker installs or waits, then it is the only copy (or 20 s are over). */
    only: async (tag) => {
      await until(`a copy of ${tag}`, async () => (await t.copies()).some(([, tags]) => tags === tag));
      await t.settled();
      await until("one copy", async () => (await t.copies()).length === 1, 20000).catch(() => {});
    },
    /** The complete copies now: [kind, the versions in it, whether it holds the engine's extras]. */
    copies: () =>
      watch.evaluate(async () => {
        const found = [];
        for (const name of (await caches.keys()).filter((n) => n.startsWith("patworks-online:")).sort()) {
          if (!(await caches.match("/pw/__complete__", { cacheName: name }))) continue;
          const cache = await caches.open(name);
          const tags = new Set();
          for (const request of await cache.keys()) if (/\.(?:js|css|html)$/.test(request.url) && !request.url.includes("/pkg/")) tags.add(/version (\w) (?:\*\/|-->)\n$/.exec(await (await cache.match(request)).text())?.[1]);
          found.push([name.split(":")[1], [...tags].sort().join("+")]);
        }
        return found;
      }),
    /** The worker that runs now, held where it has fetched `file` for a refresh; gives what lets it go on. */
    holdWorker: async (file) => {
      const worker = context.serviceWorkers().at(-1);
      await worker.evaluate((name) => {
        const { fetch } = self;
        self.fetch = async (request) => {
          const answer = await fetch(request);
          if (request.cache === "no-cache" && request.url.endsWith(name)) await new Promise((go) => ((self.isHeld = true), (self.goOn = go)));
          return answer;
        };
      }, file);
      return { held: () => until("the worker held", () => worker.evaluate(() => Boolean(self.isHeld))), go: () => worker.evaluate(() => self.goOn()) };
    },
  };
  console.log(`-- ${what}`);
  try {
    const page = await t.open();
    await t.started(page);
    await t.says(page, /^Offline copy of this build saved/);
    await t.settled();
    // From here on: the number of complete copies at every moment.
    await watch.evaluate(() => {
      globalThis.seen = [];
      const look = async () => {
        const names = [];
        for (const name of await caches.keys()) if (name.startsWith("patworks-online:") && (await caches.match("/pw/__complete__", { cacheName: name }))) names.push(name.split(":")[1]);
        // (A copy may go and another be completed between two of these answers: "none" counts only when a second look says so too.)
        if (!names.length && (await caches.keys()).length && globalThis.seen.at(-1) !== "none?") globalThis.seen.push("none?");
        else globalThis.seen.push(names.length ? names.sort().join(" ") : "none");
        setTimeout(look, 1);
      };
      look();
    });
    await run({ ...t, page });
    const seen = await watch.evaluate(() => [...new Set(globalThis.seen)].filter((s) => s !== "none?"));
    check(`${what}: a complete copy at every moment`, seen.includes("none"), false);
    check(`${what}: never more than two of a kind`, seen.filter((s) => /version version version|copy copy copy/.test(s)), []);
  } catch (error) {
    check(`${what}: ran to its end`, error.message.split("\n")[0], "");
  }
  check(`${what}: no error on a page`, errors, []);
  await context.close();
  server.closeAllConnections();
  server.close();
}
/** The server is gone: the page starts from the copy, all of it version `tag`, and the extras are there. */
async function offlineStart(t, what, tag) {
  t.site.gone = true;
  const page = await t.open();
  const got = await t.started(page, 20000).then(
    () =>
      page.evaluate(async () => {
        const tags = new Set();
        for (const { name } of performance.getEntriesByType("resource")) if (/\/pw\/[\w-]+\.(?:js|css)$/.test(name)) tags.add(/version (\w) \*\/\n$/.exec(await (await fetch(name)).text())?.[1]);
        const pw = await import(new URL("patworks.js", location.href).href);
        await pw.load();
        return [[...tags].sort().join("+"), document.getElementById("tile-rmsep").textContent, (await pw.regressionStatistics([1, 2, 3, 4], [1.5, 1.8, 3.3, 4.6])).summary.length];
      }),
    () => "does not start",
  );
  check(`${what}: with no network the page starts, all of version ${tag}, with the engine's extras`, got, [tag, got[1], 1]);
  await page.close();
  t.site.gone = false;
}
const VERSION = as17 ? "copy" : "version";

await order("both save at the same time", A, async (t) => {
  const worker = await t.holdWorker("bench.html");
  t.hold("bench-core.js");
  const tab = await t.open(); // (a page of A starts: its worker refreshes the copy)
  await worker.held();
  t.site.version = B;
  await t.update();
  await t.arrived("bench-core.js");
  await sleep(700); // (the rest of both downloads)
  await Promise.all([worker.go(), t.release("bench-core.js")]);
  await t.only("B");
  check("both save at the same time: one copy, of the new version", await t.copies(), [[VERSION, "B"]]);
  await tab.close();
  await offlineStart(t, "both save at the same time", "B");
});

await order("the new version is saved first, the old worker's refresh ends after it", A, async (t) => {
  const worker = await t.holdWorker("bench.html");
  await t.page.reload();
  await worker.held();
  t.site.version = B;
  await t.update();
  await until("the new version saved", async () => (await t.copies()).some(([, tags]) => tags === "B"));
  await worker.go();
  await t.settled();
  await sleep(500);
  const mine = (await t.copies()).filter(([kind]) => kind === VERSION);
  check("the new version first: its copy is there, whole", mine, [[VERSION, "B"]]);
  await offlineStart(t, "the new version first", "B");
  const next = await t.open();
  await t.says(next, /^Offline copy of this build saved/);
  await sleep(300);
  check("the new version first: after the next visit it is the only one", await t.copies(), [[VERSION, "B"]]);
});

await order("a file of the new version cannot be had", A, async (t) => {
  t.site.version = B;
  t.site.failing.add("bench.html");
  await t.update();
  await until("the install over", async () => !(await t.state()).installing);
  await sleep(300);
  check("a file cannot be had: the worker there was stays, with its copy", [(await t.state()).waiting, await t.copies()], [false, [["copy", "A"]]]);
  await offlineStart(t, "a file cannot be had", "A");
  t.site.failing.clear();
  const next = await t.open();
  await t.only("B");
  await t.says(next, /^Offline copy /);
  await offlineStart(t, "a file cannot be had, then the next visit", "B");
});

await order("the server still gives some files of protocol 17, its build.json among them", A, async (t) => {
  // (The engine is the same in both, so the hashes in that build.json hold.)
  const D = nextProtocol("D");
  t.site.version = { tag: "D", files: new Map([...D.files, ...["pkg/build.json", "log-views.js", "style.css"].map((path) => [path, A.files.get(path)])]) };
  const page = await t.open();
  await t.says(page, /could not be saved \(pkg\/build\.json lacks the hashes/).catch(() => {});
  check("some files still of protocol 17: refused, with the reason; the copy there was stays", [/could not be saved \(pkg\/build\.json lacks the hashes/.test(await page.textContent("#offline-status")), await t.copies()], [true, [["copy", "A"]]]);
  await offlineStart(t, "some files still of protocol 17", "A");
  t.site.version = D;
  const next = await t.open();
  await t.only("D");
  await t.says(next, /^Offline copy /);
  await offlineStart(t, "some files still of protocol 17, then the next visit", "D");
});

await order("a slow download, two tabs, a reload in between", B, async (t) => {
  t.site.slow = 400;
  const second = await t.open();
  t.site.version = C;
  const third = await t.open();
  await sleep(500);
  await t.page.reload();
  await t.started(t.page);
  t.site.slow = 0;
  await t.only("C");
  check("a slow download, two tabs: one copy, of the last version", await t.copies(), [[VERSION, "C"]]);
  await second.close();
  await third.close();
  await offlineStart(t, "a slow download, two tabs", "C");
});

await order("a version is published while a refresh is under way, sw.js as before", B, async (t) => {
  // (Only the page's files change, as in most versions: no new worker, the one there fetches the new files.)
  const later = { tag: "C", files: new Map([...C.files, ["sw.js", B.files.get("sw.js")]]) };
  t.hold("bench.html");
  await t.page.reload();
  await t.arrived("bench.html");
  await sleep(700);
  t.site.version = later;
  t.release("bench.html");
  await t.says(t.page, /could not be updated|^Offline copy of this build saved/);
  check("published while a refresh is under way: files of two versions are refused, the copy stays", [/could not be updated \(bench\.html is not from/.test(await t.page.textContent("#offline-status")), await t.copies()], [true, [[VERSION, "B"]]]);
  await offlineStart(t, "published while a refresh is under way", "B");
  await t.page.reload();
  await t.says(t.page, /^Offline copy of this build saved/);
  check("published while a refresh is under way: the next visit saves the new version", await t.copies(), [[VERSION, "C"]]);
});

await order("the workers are stopped while they save", B, async (t) => {
  t.site.version = C;
  t.site.slow = 60;
  for (const ms of [40, 120, 200, 280, 360, 440, 520, 600]) {
    await t.update();
    const page = await t.open();
    await sleep(ms);
    await t.stopWorkers();
    await page.close();
  }
  const tags = (await t.copies()).map(([, tag]) => tag);
  check("stopped while they save: only whole copies are complete", tags.every((tag) => tag === "B" || tag === "C") && tags.length > 0, true);
  await offlineStart(t, "stopped while they save", tags.at(-1));
  t.site.slow = 0;
  await t.page.reload();
  await t.only("C");
  check("stopped while they save: after the next visit one copy, of the new version", await t.copies(), [[VERSION, "C"]]);
  check("stopped while they save: nothing half-way is left", await t.watch.evaluate(async () => (await caches.keys()).length), 1);
});

// A version with a later protocol number is never saved by the worker before it, so only its own knows why it could not be.
const EARLIER_COPY = "^(The offline copy in this browser|The offline copy) is of an earlier version, from [^;]+; this version's";
const EVERY_VISIT = "Every visit with a network tries to save the version published then\\.$";
for (const [what, first, why, reason] of [
  ["a later protocol, a file that fails", A, (t) => void t.site.failing.add("bench-core.js"), "bench-core\\.js: HTTP 503"],
  [
    "a later protocol, no storage left",
    B,
    async (t) => {
      const origin = new URL(t.watch.url()).origin;
      const { usage } = await t.workers.send("Storage.getUsageAndQuota", { origin });
      await t.workers.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: usage + 1500000 });
    },
    "no storage left for it: .+",
  ],
]) {
  await order(what, first, async (t) => {
    await why(t);
    t.site.version = nextProtocol("D");
    const said = [];
    for (const path of ["", "", "monitor.html"]) {
      const page = await t.open(path);
      said.push(await t.says(page, new RegExp(`${EARLIER_COPY} could not be saved \\(${reason}\\)\\. ${EVERY_VISIT}`), 30000).then(() => "why", () => page.textContent("#offline-status")));
      await page.close();
    }
    check(`${what}: every visit says why this version's copy is not there, in both views`, said, ["why", "why", "why"]);
    check(`${what}: the copy there was stays`, (await t.copies()).map(([, tags]) => tags), [first.tag]);
    // The install fails while the page still starts, and nobody hears why: the page asks for the update itself. (Chromium
    // looks again by itself once the page has its files, other browsers need not: so it is counted that the page asks. It
    // rightly does not while an install is under way, and one that the browser's own look began could be, at any moment on a
    // busy machine. So from the failed install until the page has asked, the server refuses sw.js: such a look installs nothing.)
    if (first === A) {
      const before = t.site.failed;
      const page = await t.open("", () => {
        // The page's start waits for the engine, held here (held by the server for 4 s, it would come from the copy).
        const { fetch } = globalThis;
        const engine = new Promise((go) => (globalThis.giveEngine = go));
        globalThis.fetch = async (...given) => {
          const answer = await fetch(...given);
          if (String(given[0]?.url ?? given[0]).endsWith("pkg/patworks_wasm_bg.wasm")) await engine;
          return answer;
        };
        // The page's own look: counted, and begun once sw.js can be had again. (Where it joins one that was refused before, a second time.)
        const { update } = ServiceWorkerRegistration.prototype;
        const served = new Promise((go) => (globalThis.serveWorker = go));
        globalThis.updatesAsked = 0;
        ServiceWorkerRegistration.prototype.update = function () {
          globalThis.updatesAsked++;
          return served.then(() => update.call(this)).catch(() => update.call(this));
        };
      });
      await t.update();
      await until("the install failed", async () => t.site.failed > before && !(await t.state()).installing);
      t.site.failing.add("sw.js");
      await t.update(); // (one that had sw.js before that is over, or installs now)
      await until("no install under way", async () => !(await t.state()).installing);
      check(`${what}: also when it failed before the page listened: so far the page says nothing`, await page.textContent("#offline-status"), "");
      await page.evaluate(() => globalThis.giveEngine());
      await until("the page looks for the update", () => page.evaluate(() => globalThis.updatesAsked > 0), 30000).catch(() => {});
      t.site.failing.delete("sw.js");
      await page.evaluate(() => globalThis.serveWorker());
      await t.says(page, new RegExp(`${EARLIER_COPY} could not be saved \\(${reason}\\)`), 15000);
      check(`${what}: also when it failed before the page listened: the page looks for the update once`, await page.evaluate(() => globalThis.updatesAsked), 1);
      await page.close();
    }
    t.site.failing.clear();
    await t.workers.send("Storage.overrideQuotaForOrigin", { origin: new URL(t.watch.url()).origin });
    const page = await t.open();
    await t.only("D");
    // (Not always "saved": a script that stalls for 4 s on a busy machine comes from the copy there was, and that page asks the worker before this one.)
    await t.says(page, /^Offline copy /);
    await offlineStart(t, `${what}, then the next visit`, "D");
  });
}

await order("a later version without a file of the list, the old worker's refresh ends after it", B, async (t) => {
  const worker = await t.holdWorker("bench.html");
  await t.page.reload();
  await worker.held();
  await sleep(500); // (the rest of its download)
  t.site.version = nextProtocol("D", ["bench-core.js", "bench-kernel.js"]);
  await t.update();
  await until("the new version saved", async () => (await t.copies()).some(([, tags]) => tags === "D"));
  await worker.go();
  await t.settled();
  await sleep(500);
  check("a later version without a file of the list: its copy is there, the old worker's not", await t.copies(), [[VERSION, "D"]]);
  await offlineStart(t, "a later version without a file of the list", "D");
});

await order("a version taken back while a page of it is open", B, async (t) => {
  // (With another list of files; with the same one its own worker saves the files taken back, before that version's does.)
  t.site.version = nextProtocol("D", ["bench-core.js", "bench-kernel.js"]);
  const tabs = [await t.open(), await t.open("monitor.html")];
  await t.only("D");
  for (const tab of tabs) await t.says(tab, /^Offline copy /);
  t.site.version = C;
  // (The version put back cannot be had at first: that is not why this version's copy is gone.)
  t.site.failing.add("bench.html");
  await t.update();
  await until("the install failed", async () => t.site.failed > 0 && !(await t.state()).installing);
  t.site.failing.clear();
  await t.open();
  await t.only("C");
  const said = [];
  for (const tab of tabs) said.push(await t.says(tab, new RegExp(`${EARLIER_COPY} is not saved\\. ${EVERY_VISIT}`), 15000).then(() => "true", (error) => error.message));
  check("a version taken back: its pages promise no copy of it, in both views", said, ["true", "true"]);
  await offlineStart(t, "a version taken back", "C");
});

await order("a later version is saved, its worker still waits", B, async (t) => {
  t.site.cacheControl = "no-store";
  // (An answer that nobody reads keeps the old worker busy.)
  await t.page.evaluate(() => void (globalThis.unread = fetch("pkg/patworks_extra_bg.wasm")));
  await sleep(300);
  t.site.version = nextProtocol("D");
  await t.update();
  await until("the new version saved", async () => (await t.copies()).some(([, tags]) => tags === "D"));
  await until("its worker waits", async () => (await t.state()).waiting);
  t.site.gone = true;
  const page = await t.open();
  await t.started(page);
  await t.says(page, /./);
  check("a later version is saved, its worker still waits: the page knows the copy as its own", [(await t.state()).waiting, /^Offline copy in this browser from /.test(await page.textContent("#offline-status"))], [true, true]);
});

// The site gets an address of its own: the old one answers everything with a redirect, sw.js too.
await order("the site moves to another address", B, async (t) => {
  const there = createServer((request, response) => response.writeHead(200, { "content-type": "text/html", "access-control-allow-origin": "*" }).end(`<!DOCTYPE html><title>the new address</title><p>${request.url}</p>`));
  await new Promise((done) => there.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${there.address().port}`;
  try {
    t.site.moved = address;
    for (const path of ["", "?lv=4", "monitor.html"]) {
      const page = await t.open(path);
      check(`the site moves to another address: "${path}" opens there`, [page.url(), await page.title()], [`${address}/${path}`, "the new address"]);
      await page.close();
    }
    t.site.moved = null;
    t.site.failing.add("index.html");
    const page = await t.open();
    check("... an error page is still answered from the copy", [new URL(page.url()).pathname, /PATworks/.test(await page.title())], ["/pw/", true]);
    t.site.failing.clear();
    t.site.gone = true;
    const offline = await t.open();
    await t.started(offline);
    check("... and so is no network", new URL(offline.url()).pathname, "/pw/");
  } finally {
    there.closeAllConnections();
    there.close();
  }
});

// Three tries, since an installed worker rarely waits although nothing holds it (see settled()); with an answer that nobody reads it waits every time.
let held = 0;
for (let k = 1; k <= 3 && held === k - 1; k++) {
  await order(`a page that loads the engine's extras and never uses them (try ${k})`, B, async (t) => {
    // (Not kept by the browser: only an answer that comes from the network keeps the worker busy.)
    t.site.cacheControl = "no-store";
    await t.page.evaluate(async () => {
      globalThis.own = await import(new URL("patworks.js", location.href).href);
      await globalThis.own.load();
    });
    t.site.version = C;
    await t.update();
    await until("the new version saved", async () => (await t.copies()).some(([, tags]) => tags === "C"));
    if (!(await until("the new worker active", async () => !(await t.state()).waiting && !(await t.state()).installing, 8000).catch(() => false))) return void held++;
    await until("the copy of C alone", async () => (await t.copies()).length === 1, 10000);
    check("... and the extras work when they are used", await t.page.evaluate(async () => (await globalThis.own.regressionStatistics([1, 2, 3, 4], [1.5, 1.8, 3.3, 4.6])).summary.length), 1);
  });
}
check("a page with unused extras does not keep the new version waiting", held < 3, true);

await browser.close();
if (failures) {
  console.error(`${failures} check(s) failed.`);
  process.exit(1);
}
console.log("The offline copy was never without a complete version.");
