// Offline copy of PATworks Online. Network first: online, requests go to the
// network as usual; when the network fails, errs or stalls, the offline copy
// answers. A copy is one coherent build: each refresh is written to a new
// cache, and marked complete only after every file is stored; offline, only
// the newest complete copy is used, and a page load that started from the
// copy takes all its files from it. Only this app's caches are touched
// (other sites on the same origin keep theirs), and nothing but the app's
// own files is stored: imported data and analyses never are.

const PREFIX = "patworks-online:copy:";
// A page asks only a worker of its own protocol or later to refresh: an older
// worker, still active during an upgrade, would save a copy without the files
// added since. So PROTOCOL goes up whenever ASSETS changes, and
// tools/fixtures/sw_protocols.json records each protocol's list
// (tools/check_page.mjs holds the two together). 2: the engine is two
// modules, checked against pkg/build.json. 3: the Sample diagnostics card.
// 4: the Model checks card. 5: the Preprocessing card (prep-card.js).
// 6: the Calibration transfer card (transfer-card.js, transfer-worker.js).
// 7: the Monitoring view (monitor.html and its files).
// 8: the Calibration and test card (split-card.js). 9: the classification view (classify.js, PLS-DA).
// 10: batches (batches.js) and the pipeline contract (contract.js, which patworks.js imports).
// 11: the Batches card (batch-card.js). 12: the rule for presses (press.js).
// 13: the fit shared by the page and patworks.js (fit-core.js).
// 14: the recipe card (recipe-card.js), the fit of a recipe (recipe-fit.js) and what is shown of its model (recipe-views.js).
// 15: the code of the logs, records, locks and curation, taken out of app.js (page-state.js and the files after it in the list).
// 16: information about the samples (sample-table.js, which patworks.js imports), and files loaded on first use: a plan of what to
// leave out (curation-plan.js), the reader of Excel workbooks (workbook.js, out of table.js), and out of patworks.js the functions
// for repeat scans (scans.js) and those that plan experiments (doe-design.js).
// 17: more of patworks.js that loads on first use: challenges and spectral precision (validation-studies.js), runs of a process (process-runs.js).
// 18: the page in stages (stages.css, stages.js).
// 19: the Library (library.js, library.css, its two files built from docs/library, and example-setup.js).
const PROTOCOL = 19;
const COMPLETE = "__complete__";
const STALL_MS = 4000;
// Every file the app can load (tools/check_page.mjs checks this against web/).
const ASSETS = [
  "./",
  "index.html",
  "style.css",
  "stages.css",
  "boot.js",
  "app.js",
  "page-state.js",
  "log-entries.js",
  "records.js",
  "locked-model.js",
  "log-views.js",
  "curation.js",
  "analysis.js",
  "fit-core.js",
  "batches.js",
  "batch-card.js",
  "prep-card.js",
  "plot.js",
  "press.js",
  "stages.js",
  "patworks.js",
  "contract.js",
  "csv.js",
  "sample-table.js",
  "curation-plan.js",
  "jcamp.js",
  "spc.js",
  "opus.js",
  "mrspectra.js",
  "table.js",
  "workbook.js",
  "scans.js",
  "doe-design.js",
  "validation-studies.js",
  "process-runs.js",
  "engine-worker.js",
  "script-cell.js",
  "script-worker.js",
  "example-setup.js",
  "library.js",
  "library.css",
  "library-list.json",
  "library-data.json",
  "diagnostics-card.js",
  "diagnostics-worker.js",
  "sample-diagnostics.js",
  "model-checks.js",
  "model-checks-worker.js",
  "split-card.js",
  "recipe-card.js",
  "recipe-fit.js",
  "recipe-views.js",
  "transfer-card.js",
  "transfer-worker.js",
  "classify.js",
  "pkg/patworks_wasm.js",
  "pkg/patworks_wasm_bg.wasm",
  "pkg/patworks_extra.js",
  "pkg/patworks_extra_bg.wasm",
  "pkg/build.json",
  "data/beer.json",
  "data/bench-reference.json",
  "bench.html",
  "bench.js",
  "bench-core.js",
  "bench-worker.js",
  "monitor.html",
  "monitor.css",
  "monitor.js",
  "monitor-worker.js",
  "manifest.webmanifest",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
];
const ASSET_URLS = new Set(ASSETS.map((path) => new URL(path, self.registration.scope).href));

/** The newest complete copy, or null. */
async function currentCopy() {
  const names = (await caches.keys()).filter((name) => name.startsWith(PREFIX)).sort().reverse();
  for (const name of names) {
    const cache = await caches.open(name);
    if (await cache.match(COMPLETE)) return { name, cache };
  }
  return null;
}

let refreshing = null;

/**
 * The engine's files must all come from one build (the start module and the
 * extras module are loaded separately and must match): pkg/build.json, written
 * by tools/build.sh, lists the SHA-256 of each. A refresh that fetched files
 * of two builds (a deploy in progress, a cache serving files of mixed age) is
 * refused, and the previous copy is kept.
 */
async function checkBuild(bodies) {
  const body = (path) => bodies.find(([p]) => p === path)?.[2];
  const manifest = body("pkg/build.json");
  if (!manifest) return;
  const { files } = JSON.parse(new TextDecoder().decode(manifest));
  for (const [name, sha256] of Object.entries(files)) {
    const bytes = body(`pkg/${name}`);
    const digest = bytes && Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
    if (digest !== sha256) throw new Error(`pkg/${name} is not from the build pkg/build.json describes (an update is under way; try again later)`);
  }
}

/** Fetch every file in full, store them in a new cache, then mark it complete. */
function refreshAll() {
  refreshing ??= (async () => {
    const bodies = await Promise.all(
      ASSETS.map(async (path) => {
        const response = await fetch(new Request(path, { cache: "no-cache" }));
        if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
        // The whole body before anything is stored.
        const body = await response.arrayBuffer();
        return [path, new Response(body, { status: 200, headers: response.headers }), body];
      }),
    );
    await checkBuild(bodies);
    const name = `${PREFIX}${new Date().toISOString()}`;
    const cache = await caches.open(name);
    try {
      for (const [path, response] of bodies) await cache.put(path, response);
      await cache.put(COMPLETE, new Response(new Date().toISOString()));
    } catch (error) {
      await caches.delete(name);
      throw error;
    }
    // Keep only this copy (and other sites' caches, which are not ours).
    for (const other of await caches.keys()) {
      if (other.startsWith(PREFIX) && other !== name) await caches.delete(other);
    }
    return { count: bodies.length, at: name.slice(PREFIX.length) };
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

self.addEventListener("install", (event) => {
  // A failed first copy must not stop the page from working online.
  event.waitUntil(refreshAll().catch(() => {}).then(() => self.skipWaiting()));
});

/** The files of this version that a copy lacks (a copy saved by an older worker). */
async function missingFiles(copy) {
  const missing = [];
  for (const path of ASSETS) if (!(await copy.cache.match(path))) missing.push(path);
  return missing;
}

self.addEventListener("activate", (event) => {
  // A copy saved by an older version (or none, if the install's refresh
  // failed) is refreshed now; the pages are told.
  event.waitUntil(
    self.clients.claim().then(async () => {
      const copy = await currentCopy();
      if (copy && !(await missingFiles(copy)).length) return;
      const message = await refreshAll().then(
        (done) => ({ type: "refreshed", ...done }),
        (error) => ({ type: "refresh-failed", message: error.message }),
      );
      for (const client of await self.clients.matchAll()) client.postMessage(message);
    }),
  );
});

self.addEventListener("message", (event) => {
  const reply = (message) => event.source?.postMessage(message);
  if (event.data?.type === "refresh") {
    event.waitUntil(
      refreshAll().then(
        (done) => reply({ type: "refreshed", ...done }),
        (error) => reply({ type: "refresh-failed", message: error.message }),
      ),
    );
  } else if (event.data?.type === "status") {
    event.waitUntil(
      currentCopy().then(async (copy) =>
        reply({
          type: "status",
          protocol: PROTOCOL,
          at: copy ? await (await copy.cache.match(COMPLETE)).text() : null,
          missing: copy ? await missingFiles(copy) : [],
        }),
      ),
    );
  }
});

// Page loads (clients) that started from the copy take every file from it, so
// a flaky network cannot mix builds within one page.
const fromCopy = new Set();

async function fromCache(request) {
  const copy = await currentCopy();
  if (!copy) return null;
  const hit = await copy.cache.match(request, { ignoreSearch: true });
  if (hit) return hit;
  if (request.mode === "navigate") return copy.cache.match("index.html");
  return null;
}

async function networkFirst(event) {
  const { request } = event;
  const appFile = ASSET_URLS.has(request.url.split("?")[0]) || request.mode === "navigate";
  if (fromCopy.has(event.clientId)) {
    const cached = await fromCache(request);
    if (cached) return cached;
  }
  const network = fetch(request);
  let stalled;
  const stall = appFile ? new Promise((resolve) => (stalled = setTimeout(resolve, STALL_MS, "stalled"))) : null;
  try {
    const answer = await (stall ? Promise.race([network, stall]) : network);
    clearTimeout(stalled);
    if (answer !== "stalled" && (answer.ok || !appFile)) return answer;
    // An error page or a stalled request: the copy, if there is one.
    const cached = await fromCache(request);
    if (cached) {
      if (request.mode === "navigate" && event.resultingClientId) fromCopy.add(event.resultingClientId);
      return cached;
    }
    return answer === "stalled" ? network : answer;
  } catch {
    clearTimeout(stalled);
    const cached = await fromCache(request);
    if (cached) {
      if (request.mode === "navigate" && event.resultingClientId) fromCopy.add(event.resultingClientId);
      return cached;
    }
    return Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  if (!request.url.startsWith(self.registration.scope)) return;
  event.respondWith(networkFirst(event));
});
