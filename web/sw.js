// Offline copy of PATworks Online. Network first: online, requests go to the
// network as usual; when the network fails, errs or stalls, the offline copy
// answers. A copy is one version: every file is held to the hashes published
// with it (checkBuild), each refresh is written to a new cache, and marked
// complete only after every file is stored; offline, only the newest complete
// copy is used, and a page load that started from the copy takes all its
// files from it. Only this app's caches are touched (other sites on the same
// origin keep theirs), and nothing but the app's own files is stored:
// imported data and analyses never are.
//
// There is a complete copy at every moment from the first one on, whatever
// runs beside what and wherever a worker is stopped, because:
//   1. a copy is deleted only once a newer one is complete (tidy), and the
//      newest complete one is what every worker from here on answers from. So
//      a later sw.js may change neither PREFIX, COMPLETE nor that rule;
//   2. an update is installed only with a complete copy of its own version;
//      until then the worker before it stays, with its copy ("install");
//   3. one worker at a time stores (alone), so there are never more than two
//      complete copies; one stopped half-way is cleared away by the next.
// Up to protocol 17 the workers of two versions could delete each other's
// copy, since each deleted every cache but its own. Those workers cannot be
// changed, but they know only the names that start with EARLIER: ours start
// otherwise, theirs are never answered from, and go once a worker of this
// kind is active (dropEarlier). So to take a version back, publish its other
// files again with this sw.js (its list and PROTOCOL as they were, or a new
// number): the sw.js of protocol 17 would leave our copy beside its own.
// tools/check_offline.mjs runs this file through the orders of all that;
// tools/check_offline_page.mjs does so in a browser.

const PREFIX = "patworks-online:version:";
const EARLIER = "patworks-online:copy:";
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
// 19: what the columns of a file are (columns-card.js), and what they say of the samples (samples-card.js).
// 20: the Library (library.js, library.css, its two files built from docs/library, and example-setup.js),
// and the export of a model as Python, out of patworks.js (model-export.js).
// 21: studies.js, families.js and the module of the later families (pkg/patworks_more), with their files, each under the name of its family below.
// 22: files of the later families, each under the name of its family below, and reports (reports.js).
// 23: several responses (responses.js), the example studies (example-studies.js, mat.js and their data), figures (plots.js, figure.js), later families,
// and out of patworks.js the path searches and bootstraps (refits.js).
// 24: the models of trees, the font of the headings, and the reports of a fitted model, out of reports.js (report-models.js, report-parts.js, report-validation.js).
// 25: figures in the reports, with their pictures in the saved file.
const PROTOCOL = 25;
const COMPLETE = "__complete__";
const STALL_MS = 4000;
// Every file the app can load (tools/check_page.mjs checks this against web/),
// but those of data/on-demand/: large example data, fetched when a script asks
// for it, and never saved here (tools/stamp_build.mjs leaves them out too).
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
  "columns-card.js",
  "samples-card.js",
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
  "model-export.js",
  "studies.js",
  "families.js",
  "responses.js",
  "example-studies.js",
  "mat.js",
  "refits.js",
  "fonts/WouhSans-0.4.woff2",
  "fonts/WouhSans_LICENSE.txt",
  "report-parts.js",
  "report-validation.js",
  "report-pictures.js",
  "report-figures.js",
  // ---- envelope
  "envelope.js",
  // ---- robust
  "robust.js",
  // ---- explain
  "explain.js",
  // ---- impute
  "impute.js",
  "column-steps.js",
  // ---- svm
  "svm.js",
  // ---- projection
  "projection.js",
  // ---- maps
  "maps.js",
  // ---- multiway
  "multiway.js",
  // ---- imaging
  "imaging.js",
  // ---- trees
  "trees.js",
  // ---- regression
  "regression.js",
  // ---- plots
  "plots.js",
  "figure.js",
  // ---- performance
  "method-performance.js",
  // ---- reports
  "reports.js",
  "report-models.js",
  // ----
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
  "pkg/patworks_more.js",
  "pkg/patworks_more_bg.wasm",
  "pkg/build.json",
  "data/beer.json",
  "data/iris.json",
  "data/train_spectra.csv",
  "data/train_hplc.csv",
  "data/CHEMOTOOLS_LICENSE.txt",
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

/** Our copies, complete or not, the newest first (a name ends in the time at which its version was the published one). */
const copies = async () => (await caches.keys()).filter((name) => name.startsWith(PREFIX)).sort().reverse();

/** The newest complete copy, or null. */
async function currentCopy() {
  for (let looked = null; ; ) {
    const names = await copies();
    for (const name of names) {
      const cache = await caches.open(name);
      if (await cache.match(COMPLETE)) return { name, cache };
    }
    // One listed may have been deleted before it was looked at: then a newer one is complete, and in the next list.
    if (names.join() === looked) return null;
    looked = names.join();
  }
}

/** Delete every copy but the newest complete one (see 1. at the top). Called alone, where the browser has locks: nobody is storing one then. */
async function tidy() {
  const copy = await currentCopy();
  for (const name of await copies()) if (navigator.locks ? name !== copy?.name : name < copy?.name) await caches.delete(name);
}

/** `run` while no other worker or tab is in it; a worker that is stopped frees it. (Without locks, before Safari 15.4, the order of the names still keeps the newest complete copy.) */
const alone = (run) => (navigator.locks ? navigator.locks.request("patworks-online:offline-copy", run) : run());

/** Once a worker of this kind is active and has a copy, those of the workers up to protocol 17 serve nobody. */
async function dropEarlier() {
  if (await currentCopy()) for (const name of await caches.keys()) if (name.startsWith(EARLIER)) await caches.delete(name);
}

/** Whether this file was published with the hashes of every file of web/ (tools/stamp_build.mjs, which writes them, makes this true). */
const STAMPED = false;

let refreshing = null;

/**
 * Every file must come from one version: pkg/build.json lists the SHA-256 of
 * each engine file (`files`, tools/build.sh) and, where the page is published,
 * of every file of web/ (`site`, tools/stamp_build.mjs; a page served straight
 * from the repository has none). A refresh that fetched files of two versions
 * (one is being published, a cache serves files of mixed age), or a version
 * with other files than this worker lists, is refused; the copy there is stays.
 * So is a build.json without `site`, if this worker was published with one: it
 * is of a version up to protocol 17, and the other files may be of either.
 */
async function checkBuild(bodies) {
  const manifest = bodies.get("pkg/build.json");
  if (!manifest) return;
  const { files, site } = JSON.parse(new TextDecoder().decode(manifest));
  if (STAMPED && !site) throw new Error("pkg/build.json lacks the hashes this version was published with (an update is under way; try again later)");
  const wanted = new Map(Object.entries(files).map(([name, sha256]) => [`pkg/${name}`, sha256]));
  if (site) for (const [path, sha256] of [...Object.entries(site), ["./", site["index.html"]]]) wanted.set(path, sha256);
  // (A file this worker does not list was not fetched, and one the version no longer has is not wanted: both fail below, and that version's own worker saves it.)
  for (const path of new Set([...wanted.keys(), ...(site ? bodies.keys() : [])])) {
    if (path === "pkg/build.json") continue;
    const bytes = bodies.get(path);
    const digest = bytes && Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
    if (digest !== wanted.get(path)) throw new Error(`${path} is not from the build pkg/build.json describes (an update is under way; try again later)`);
  }
}

/** Store the files as a new copy, then mark it complete. `at`: when their version was the published one; `manifest`: its build.json. */
async function store(responses, at, manifest) {
  await tidy(); // (what a stopped worker left; so there is one copy at most beside the new one)
  const copy = await currentCopy();
  const now = new Date().toISOString(); // (after it: a copy completed meanwhile, without locks, is not one of the future)
  const newest = copy?.name.slice(PREFIX.length).replace(/(\.\d{3})\d+/, "$1") ?? ""; // (without the digits of `name`)
  // The copy there is may be this version already, or a later one that another worker stored while this one was fetching.
  const later = at < newest && newest <= now;
  const there = await (await copy?.cache.match("pkg/build.json"))?.text();
  // (With every file's hash in its build.json, a copy is whole: checkBuild. A later version may have dropped files that this worker lists.)
  const whole = Boolean(there && JSON.parse(there).site);
  if (whole ? later || there === manifest : later && !(await missingFiles(copy)).length) return newest;
  // (Not after the newest one there is: the clock was set back.)
  const time = at > newest ? at : new Date(Date.parse(newest) + 1).toISOString();
  // Two workers that store at once, without locks, may have the same time: more digits of it, drawn, keep one from writing into the other's copy, or deleting it.
  const name = PREFIX + (navigator.locks ? time : time.replace("Z", `${String(Math.random()).slice(2, 11).padEnd(9, "0")}Z`));
  const cache = await caches.open(name);
  try {
    for (const [path, response] of responses) await cache.put(path, response);
    await cache.put(COMPLETE, new Response(time, { headers: { protocol: PROTOCOL } }));
    // Deleted meanwhile (by the browser, or the person), a cache still takes files, and is lost.
    if (!(await caches.match(COMPLETE, { cacheName: name }))) throw new Error("the browser removed the copy while it was saved");
  } catch (error) {
    await caches.delete(name);
    throw error;
  }
  await tidy();
  return time;
}

/** Fetch every file in full, hold them to their hashes, then store them. */
function refreshAll() {
  refreshing ??= (async () => {
    const bodies = new Map();
    let at;
    const responses = await Promise.all(
      ASSETS.map(async (path) => {
        const response = await fetch(new Request(path, { cache: "no-cache" }));
        if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
        if (path === "pkg/build.json") at = new Date().toISOString();
        // The whole body before anything is stored.
        const body = await response.arrayBuffer();
        bodies.set(path, body);
        return [path, new Response(body, { status: 200, headers: response.headers })];
      }),
    );
    await checkBuild(bodies);
    return { count: responses.length, at: await alone(() => store(responses, at, new TextDecoder().decode(bodies.get("pkg/build.json")))) };
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** Why a copy could not be saved, for the page's line about it. */
const reason = (error) => (error.name === "QuotaExceededError" ? `no storage left for it: ${error.message}` : error.message);

/** Tell the open pages why this worker is not installed: the one before it knows nothing of it. (Pages of other sites on this origin are left alone.) */
async function tellPages(error) {
  for (const page of await self.clients.matchAll({ includeUncontrolled: true })) if (page.url.startsWith(self.registration.scope)) page.postMessage({ type: "install-failed", message: reason(error) });
}

self.addEventListener("install", (event) => {
  // Without a copy of its own an update is not installed: the worker there is
  // stays, with its copy, and the next visit tries again. The first worker of
  // all has nothing to keep: it starts, and the page asks it for a copy again.
  event.waitUntil(
    refreshAll()
      .catch(async (error) => {
        if (!self.registration.active) return;
        await tellPages(error);
        throw error;
      })
      .then(() => self.skipWaiting()),
  );
});

/** The files of this version that a copy lacks (a copy saved by an older worker). */
async function missingFiles(copy) {
  const missing = [];
  for (const path of ASSETS) if (!(await copy.cache.match(path))) missing.push(path);
  return missing;
}

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim().then(dropEarlier));
});

self.addEventListener("message", (event) => {
  const reply = (message) => event.source?.postMessage(message);
  if (event.data?.type === "refresh") {
    event.waitUntil(
      dropEarlier()
        .then(refreshAll)
        .then(
          (done) => reply({ type: "refreshed", ...done }),
          (error) => reply({ type: "refresh-failed", message: reason(error) }),
        )
        .then(dropEarlier),
    );
  } else if (event.data?.type === "status") {
    event.waitUntil(
      currentCopy().then(async (copy) => {
        const mark = await copy?.cache.match(COMPLETE);
        // The protocol of the worker that saved it: a later one than this, while that worker still waits to take over.
        const saved = Number(mark?.headers.get("protocol") ?? PROTOCOL);
        reply({
          type: "status",
          protocol: PROTOCOL,
          saved,
          at: mark ? await mark.text() : null,
          missing: copy && saved <= PROTOCOL ? await missingFiles(copy) : [],
        });
      }),
    );
  }
});

// Pages and workers (clients) that started from a copy take every file from
// that one, so neither a flaky network nor a newer copy mixes versions within
// one page (while this worker runs; one started again does not know them).
const fromCopy = new Map();

/** The answer from a copy, or null; a page or worker it starts belongs to that copy. */
async function fromCache(event, copy) {
  if (!copy) return null;
  const { request } = event;
  const hit = (await copy.cache.match(request, { ignoreSearch: true })) ?? (request.mode === "navigate" ? await copy.cache.match("index.html") : null);
  if (hit && event.resultingClientId) fromCopy.set(event.resultingClientId, copy);
  return hit;
}

async function networkFirst(event) {
  const { request } = event;
  const appFile = ASSET_URLS.has(request.url.split("?")[0]) || request.mode === "navigate";
  if (fromCopy.has(event.clientId)) {
    const cached = await fromCache(event, fromCopy.get(event.clientId));
    if (cached) return cached;
  }
  const network = fetch(request);
  let stalled;
  const stall = appFile ? new Promise((resolve) => (stalled = setTimeout(resolve, STALL_MS, "stalled"))) : null;
  try {
    const answer = await (stall ? Promise.race([network, stall]) : network);
    clearTimeout(stalled);
    // A page that has moved is no error page: the browser follows the redirect, which a worker sees as neither ok nor with a
    // status. (The browser takes no redirected sw.js, so a worker that kept the page here could never be replaced.)
    if (answer !== "stalled" && (answer.ok || answer.type === "opaqueredirect" || !appFile)) return answer;
    // An error page or a stalled request: the copy, if there is one.
    const cached = await fromCache(event, await currentCopy());
    if (cached) return cached;
    return answer === "stalled" ? network : answer;
  } catch {
    clearTimeout(stalled);
    const cached = await fromCache(event, await currentCopy());
    if (cached) return cached;
    return Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  if (!request.url.startsWith(self.registration.scope)) return;
  event.respondWith(networkFirst(event));
});
