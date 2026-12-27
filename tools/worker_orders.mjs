// web/sw.js run without a browser, in every kind of order: workers of two or
// three versions, two pages, a version published while files are fetched,
// answers that fail, a network that goes, workers stopped at any step. Each
// thing a worker waits for (a file, a cache, a lock, a hash) is one step, and
// a seeded draw decides which of the steps now possible comes next, so a run
// can be repeated. After every step the caches are looked at. Used by
// tools/check_offline.mjs.
//
// What it takes from a browser is written down here, not observed: a cache
// deleted while a worker still holds it takes files and is lost; a lock ends
// with its worker; an update waits, or does not wait, for what the worker
// before it is doing (browsers differ, so both are drawn).

import { createHash } from "node:crypto";
import { ON_DEMAND } from "./stamp_build.mjs";

const BASE = "https://site.example/pw/";
const COMPLETE = `${BASE}__complete__`;
/** Said of what a worker of protocol 17 does while it is the active one, or leaves behind: it cannot be changed any more. */
export const EARLIER = " (worker of protocol 17)";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest();

/** sw.js with a list of a few files, as version `tag` publishes it. */
export const workerOf = (sw, files, { tag, protocol }) =>
  sw
    .replace(/const ASSETS = \[[\s\S]*?\n\];/, `const ASSETS = ${JSON.stringify(["./", ...[...files].sort()])};`)
    .replace(/const PROTOCOL = \d+;/, `const PROTOCOL = ${protocol};`) + `\n// ${tag}\n`;

/** The files that an offline copy of a version has. */
const saved = (files) => [...files.keys()].filter((path) => !path.startsWith(ON_DEMAND));

/** A version of a small site: { tag, protocol, files: path -> text }. `stamp` gives build.json's text. */
export function siteOf(tag, { sw, protocol, more = [], stamp }) {
  const files = new Map(["index.html", "app.js", "plot.js", "pkg/engine.wasm", ...more].map((path) => [path, Buffer.from(`${path} of ${tag}`)]));
  const engine = { "engine.wasm": sha256(files.get("pkg/engine.wasm")).toString("hex") };
  files.set("pkg/build.json", Buffer.from(JSON.stringify({ files: engine, of: tag })));
  if (stamp) files.set("pkg/build.json", Buffer.from(JSON.stringify({ ...JSON.parse(stamp(files)), of: tag })));
  const listed = saved(files);
  files.set("sw.js", Buffer.from(workerOf(sw, listed, { tag, protocol })));
  return { tag, protocol, files };
}

class Answer {
  constructor(body = "", { status = 200, headers = {} } = {}) {
    this.body = Buffer.from(body);
    Object.assign(this, { status, headers: headers instanceof Map ? headers : new Map(Object.entries(headers)), ok: status >= 200 && status < 300 });
  }
  static error() {
    return new Answer("", { status: 0 });
  }
  async arrayBuffer() {
    return new Uint8Array(this.body).buffer;
  }
  async text() {
    return this.body.toString();
  }
}
const urlOf = (request) => new URL(typeof request === "string" ? request : request.url, BASE).href;
class Ask {
  constructor(path, init = {}) {
    Object.assign(this, { url: new URL(path, BASE).href, method: "GET", mode: "cors", ...init });
  }
}

/**
 * One run. `versions`: the sites in the order they are published; `clock`:
 * the device's clock is set, a few days forward or back; `locks`: whether the
 * browser has them; `slow`: the first worker is a slow one, so that much of
 * what it began ends after the next version is there; `full`: how often a
 * file finds no storage left; `stale`: how often the server still gives a
 * file of the version before; `instant`: many steps fall into one millisecond
 * of the clock, as they do on a fast device. Gives { faults: [what went
 * wrong], steps }.
 */
export async function runOrder({ versions, seed, clock = false, locks: hasLocks = true, slow = false, full = 0, stale = 0, instant = false }) {
  // ---------------------------------------------------------------- draws
  let x = seed * 2654435761 + 1;
  const draw = () => {
    x = (x ^ (x << 13)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ (x << 5)) >>> 0;
    return x / 4294967296;
  };
  const one = (list) => list[Math.floor(draw() * list.length)];
  const faults = new Set();
  let now = Date.parse("2026-12-24T10:00:00Z");
  class Clock extends Date {
    constructor(...given) {
      super(...(given.length ? given : [now]));
    }
    static now() {
      return now;
    }
  }
  // ---------------------------------------------------------------- the browser's side
  let steps = []; // [worker, run]: what may come next
  let published = versions[0];
  let online = true;
  let quiet = false;
  const caches = new Map(); // name -> path -> Answer
  const step = (worker, run) => new Promise((done, failed) => steps.push([worker, () => Promise.resolve().then(run).then(done, failed)]));
  const locks = new Map(); // name -> worker
  const queue = []; // [name, worker, start]
  const grant = () => {
    for (const waiting of [...queue]) {
      const [name, worker, start] = waiting;
      if (locks.has(name)) continue;
      queue.splice(queue.indexOf(waiting), 1);
      locks.set(name, worker);
      start();
    }
  };
  const cacheFor = (worker, files) => ({
    match: (request, { ignoreSearch = false } = {}) => step(worker, () => files.get(ignoreSearch ? urlOf(request).split("?")[0] : urlOf(request))),
    put: (request, answer) =>
      step(worker, () => {
        if (!quiet && full && draw() < full) throw Object.assign(new Error("Quota exceeded."), { name: "QuotaExceededError" });
        files.set(urlOf(request), answer);
      }),
  });
  const running = []; // every worker made
  const registration = { scope: BASE, active: null, waiting: null, installing: null };
  const answers = []; // what the pages hear

  /** The pages as a worker sees them; one of another site on the same origin is among those it does not control. */
  const openPages = (worker, uncontrolled) => [
    ...pages.map((page) => ({ url: BASE, postMessage: (data) => ((worker.told = true), page.hear(data, worker)) })),
    ...(uncontrolled ? [{ url: new URL("../other/", BASE).href, postMessage: () => faults.add("a page of another site got a message") }] : []),
  ];

  /** A worker: the text it runs, and (while it runs) what it listens to. */
  function workerFrom(text) {
    const worker = { text, on: null, busy: 0, run: 0, speed: slow ? (running.length ? 25 : 1) : one([1, 1, 5, 25]) }; // (one may be much slower than another)
    worker.start = () => {
      worker.on = {};
      worker.run++;
      const run = { of: worker, run: worker.run, speed: worker.speed };
      const self = {
        registration,
        location: new URL("sw.js", BASE),
        clients: { claim: async () => {}, matchAll: async ({ includeUncontrolled = false } = {}) => openPages(worker, includeUncontrolled) },
        skipWaiting: async () => void (worker.eager = true),
        addEventListener: (type, listener) => (worker.on[type] = listener),
      };
      const fetched = (request) =>
        step(run, () => {
          const path = urlOf(request).slice(BASE.length).split("?")[0] || "index.html";
          if (!online) throw new TypeError("Load failed");
          if (!quiet && draw() < 0.02) return new Answer("", { status: 503 });
          const from = !quiet && stale && published !== versions[0] && draw() < stale ? versions[versions.indexOf(published) - 1] : published;
          const file = from.files.get(path);
          return file ? new Answer(file) : new Answer("", { status: 404 });
        });
      const store = {
        keys: () => step(run, () => [...caches.keys()]),
        has: (name) => step(run, () => caches.has(name)),
        delete: (name) => step(run, () => caches.delete(name)),
        open: (name) => step(run, () => (caches.has(name) || caches.set(name, new Map()), cacheFor(run, caches.get(name)))),
        match: (request, { cacheName }) => step(run, () => caches.get(cacheName)?.get(urlOf(request))),
      };
      const navigator = hasLocks && {
        locks: {
          request: (name, inside) =>
            new Promise((done, failed) => {
              const end = () => {
                if (locks.get(name) === run) locks.delete(name);
                grant();
              };
              queue.push([name, run, () => step(run, inside).then((v) => (end(), done(v)), (e) => (end(), failed(e)))]);
              grant();
            }),
        },
      };
      const crypto = { subtle: { digest: (_, bytes) => step(run, () => new Uint8Array(sha256(Buffer.from(bytes))).buffer) } };
      // (No timer: a stalled answer is not among the orders tried here.)
      new Function("self", "caches", "fetch", "navigator", "crypto", "Response", "Request", "Date", "setTimeout", "clearTimeout", "Math", text)(self, store, fetched, navigator || {}, crypto, Answer, Ask, Clock, () => 0, () => {}, Object.create(Math, { random: { value: draw } }));
    };
    /** Send it an event; it starts for that if it is not running. Gives how what it waits for ends; never, if it is stopped. */
    worker.send = (type, event) => {
      if (!worker.on) worker.start();
      const { run } = worker;
      worker.busy++;
      const waits = [];
      worker.on[type]?.({ ...event, waitUntil: (p) => waits.push(p), respondWith: (p) => waits.push(p) });
      return Promise.all(waits).then(
        (values) => (worker.run === run && worker.on && worker.busy--, { values }),
        (error) => (worker.run === run && worker.on && worker.busy--, { error }),
      );
    };
    /** Stop it here: nothing it was waiting for comes back, and its locks are free. */
    worker.stop = () => {
      if (!worker.on) return;
      const mine = (run) => run.of === worker;
      worker.on = null;
      worker.busy = 0;
      steps = steps.filter(([run]) => !mine(run));
      for (const waiting of queue.filter(([, run]) => mine(run))) queue.splice(queue.indexOf(waiting), 1);
      for (const [name, run] of locks) if (mine(run)) locks.delete(name);
      worker.stopped?.();
      grant();
    };
    running.push(worker);
    return worker;
  }

  /** What a browser does on a visit: ask for sw.js, and install it if it is another one. */
  function lookForUpdate() {
    if (!online) return;
    const text = published.files.get("sw.js").toString();
    if ([registration.installing, registration.waiting, registration.active].find(Boolean)?.text === text || registration.installing) return;
    const worker = workerFrom(text);
    registration.installing = worker;
    const over = ({ error }) => {
      if (registration.installing !== worker) return;
      registration.installing = null;
      worker.stopped = null;
      if (error) {
        if (error !== true && registration.active && pages.length && !worker.told) faults.add("a new version could not be saved, and no page is told why");
        return worker.stop();
      }
      registration.waiting?.stop();
      registration.waiting = worker;
    };
    worker.stopped = () => over({ error: true });
    worker.send("install", {}).then(over);
  }
  const maybeActivate = () => {
    const { waiting, active } = registration;
    if (!waiting?.eager || (active?.busy && (quiet || draw() < 0.8))) return; // (rarely, it does not wait for the one before it)
    registration.waiting = null;
    registration.active = waiting;
    if (active && !active.busy) active.stop();
    waiting.send("activate", {}).then(() => pages.forEach((page) => page.ask()));
  };
  /** A page of the version published now, as app.js does it: asks the active worker for its status, and one of its protocol or later to refresh, once; for an earlier one it looks for the update. */
  const pages = [];
  function openPage() {
    const page = { protocol: published.protocol, asked: false };
    page.ask = () => {
      const worker = registration.active;
      worker?.send("message", { data: { type: "status" }, source: { postMessage: (data) => page.hear(data, worker) } });
    };
    page.hear = (data, worker) => {
      answers.push(data.type);
      if (data.type !== "status" || page.asked || !online) return;
      if (!(data.protocol >= page.protocol)) return void ((data.saved ?? data.protocol) >= page.protocol || registration.waiting || lookForUpdate());
      page.asked = true;
      worker.send("message", { data: { type: "refresh" }, source: { postMessage: (d) => page.hear(d, worker) } });
    };
    pages.push(page);
    if (pages.length > 2) pages.shift();
    lookForUpdate();
    page.ask();
  }
  /** A page that starts with no network: every file answered, and all of one version (unless the worker changes meanwhile: it knows its pages only while it runs). */
  let starting = 0;
  async function startOffline() {
    const worker = registration.active;
    if (!worker || online || starting) return;
    starting++;
    const id = `page ${now} ${draw()}`;
    const { run } = worker;
    const same = () => registration.active === worker && worker.run === run && worker.on;
    const tags = new Set();
    for (const path of ["./?lv=4", "app.js", "plot.js", "pkg/engine.wasm"]) {
      const event = { request: new Ask(path, { mode: path === "./?lv=4" ? "navigate" : "cors" }), clientId: path === "./?lv=4" ? "" : id, resultingClientId: path === "./?lv=4" ? id : "" };
      if (!same() || online) break;
      const { values } = await Promise.race([worker.send("fetch", event), new Promise((gone) => (worker.stopped = () => gone({})))]);
      if (!values || online) break;
      if (!values[0]?.ok) faults.add(`offline, no answer for a file${by(worker)}`);
      else tags.add(/ of (\S+)$/.exec(values[0].body.toString())?.[1]);
    }
    worker.stopped = null;
    if (tags.size > 1) faults.add(`a page that started from the copy got files of two versions${by(worker)}`);
    starting--;
  }

  // ---------------------------------------------------------------- what must hold after every step
  const kindOf = (worker) => (/patworks-online:version:/.test(worker?.text) ? "patworks-online:version:" : "patworks-online:copy:");
  const all = () =>
    [...caches].filter(([, files]) => files.has(COMPLETE)).map(([name, files]) => {
      const tags = [...files].filter(([url]) => url !== COMPLETE && !url.endsWith("build.json")).map(([, a]) => a.body.toString().split(" of ")[1]);
      const manifest = files.get(`${BASE}pkg/build.json`);
      const version = manifest && versions.find((v) => v.tag === JSON.parse(manifest.body).of);
      return { name, tags: [...new Set(tags)], whole: Boolean(version) && saved(version.files).length === files.size - 1 }; // ("./" and "__complete__" are not in the version, sw.js is)
    });
  const by = (worker) => (kindOf(worker) === "patworks-online:copy:" ? EARLIER : "");
  let had = "";
  let newest = 0; // the latest version a copy of ours has been of
  const look = () => {
    const kind = kindOf(registration.active);
    const complete = all();
    const usable = complete.filter(({ name }) => name.startsWith(kind)).sort((a, b) => (a.name < b.name ? 1 : -1));
    if (usable.length) had = kind;
    else if (had === kind) faults.add(`no complete copy that the active worker uses${by(registration.active)}`);
    const answersFrom = usable[0];
    if (answersFrom?.tags.length > 1) faults.add(`the active worker answers from files of two versions${by(registration.active)}`);
    if (answersFrom && !answersFrom.whole) faults.add(`the active worker answers from a copy that lacks files of its version${by(registration.active)}`);
    const last = complete.filter(({ name }) => name.startsWith("patworks-online:version:")).sort((a, b) => (a.name < b.name ? 1 : -1))[0];
    const version = versions.findIndex(({ tag }) => tag === last?.tags[0]);
    if (version >= 0 && version < newest) faults.add("a copy replaced by one of an earlier version");
    newest = Math.max(newest, version);
    const ours = complete.filter(({ name }) => name.startsWith("patworks-online:version:")).length;
    // (A worker of protocol 17 has two for a moment itself, whatever the new one does, and leaves both if it is stopped then.)
    if (ours > 2) faults.add("more than two complete copies");
    else if (complete.length > 2) faults.add(`more than two complete copies${EARLIER}`);
  };

  // ---------------------------------------------------------------- the run
  const settle = () => new Promise((done) => setImmediate(done));
  let count = 0;
  const go = async () => {
    let at = draw() * steps.reduce((sum, [run]) => sum + run.speed, 0);
    const next = steps.findIndex(([run]) => (at -= run.speed) < 0);
    const [[, run]] = steps.splice(Math.max(next, 0), 1);
    now += instant ? Number(draw() < 0.02) : 1 + Math.floor(draw() * 400);
    run();
    await settle();
    maybeActivate();
    look();
    count++;
  };
  const rest = async (most = 5000) => {
    await settle();
    maybeActivate();
    await settle();
    for (let k = 0; steps.length && k < most; k++) await go();
    if (steps.length) faults.add("it does not come to rest");
  };
  // The first version is there with its copy, and at rest.
  quiet = true;
  openPage();
  await rest();
  quiet = false;
  if (!all().length) return { faults: ["the first visit saved no copy"], steps: count };
  // Then everything beside everything.
  let next = 1;
  const publishAt = versions.slice(1).map(() => Math.floor(draw() * 60));
  for (let k = 0; k < 260; k++) {
    if (next < versions.length && k >= publishAt.slice(0, next).reduce((a, b) => a + b, 0)) published = versions[next++];
    const d = draw();
    if (d < 0.04 || k === 0) openPage();
    else if (d < 0.05) one([registration.installing, registration.waiting, registration.active].filter(Boolean))?.stop();
    else if (d < 0.06) online = !online;
    else if (d < 0.07 && clock) now += (draw() - 0.5) * 7 * 864e5;
    if (!online && draw() < 0.2) startOffline();
    await settle();
    maybeActivate();
    if (steps.length) await go();
    look();
  }
  // In the end the network is back, and somebody visits twice: one copy, of the version published last, and its worker.
  online = true;
  quiet = true;
  for (const _ of [1, 2]) {
    await rest();
    pages.length = 0;
    openPage();
  }
  await rest();
  const left = [...caches.keys()];
  if (left.length !== 1 || !all()[0]?.whole || all()[0].tags.join() !== versions.at(-1).tag) faults.add(`in the end not one copy of the last version`);
  if (!registration.active?.text.endsWith(`// ${versions.at(-1).tag}\n`)) faults.add("in the end not the last version's worker");
  return { faults: [...faults], steps: count };
}
