#!/usr/bin/env node
// The offline copy holds every file the page can ask for. Needs no browser:
//   - what web/ holds is what sw.js lists (ASSETS), sw.js itself left out, and
//     the large files of data/on-demand/, which are fetched when a script asks
//     for one: never listed, never in a page or in what it starts with, and
//     each named by a file that patworks.js loads later;
//   - no listed file has a name for which a server may say Content-Encoding
//     (.gz and the like): the worker would get it unpacked, find another hash than
//     the published one, and never save a copy;
//   - what the pages, modules, workers and style sheets of web/ name (script,
//     link, import, new Worker, new URL, fetch, url(), the manifest's icons)
//     exists and is listed, and every listed file is a page or something a
//     page leads to (or sw.js reads), or a licence text whose place such a file
//     tells, so nothing is saved for no reason;
//   - the list is the one recorded for its protocol (sw.js PROTOCOL,
//     tools/fixtures/sw_protocols.json), the protocol is the newest recorded,
//     each protocol's list differs from the one before, and every page that
//     registers the worker asks for that protocol (OFFLINE_PROTOCOL).
// A file added to web/ and forgotten in one of them fails here, by name.
//
// And the copy is never lost: sw.js itself is run, without a browser, through
// orders of refresh, install, activate, two pages, a version published in
// between, a file renamed or gone, a version taken back, failing answers, no
// storage left, no network, and workers stopped at any step
// (worker_orders.mjs), after the worker of protocol 17 (from git, so this
// needs the repository's history) and after its own kind. The worker of 17
// fails there, and so does sw.js with any one of its rules taken out.
//
//   node tools/check_offline.mjs

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { assetsOf, protocolOf, withFiles } from "./new_protocol.mjs";
import { laterParts } from "./later_parts.mjs";
import { ON_DEMAND, stampedBuild, stampedWorker } from "./stamp_build.mjs";
import { EARLIER, runOrder, siteOf } from "./worker_orders.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

/** The files a file of web/ names, as [name, path in web/]. In any quotes, but only names written out whole: one put together at run time cannot be found. */
function named(path, text) {
  const here = dirname(path) === "." ? "" : `${dirname(path)}/`;
  const found = [];
  const add = (name, base = here) => {
    const clean = name.split(/[?#]/)[0];
    if (!clean || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(name)) return; // another scheme or host (data:, https:)
    found.push(clean === "./" || clean === "." ? "index.html" : normalize(base + clean));
  };
  const each = (pattern, base) => [...text.matchAll(pattern)].forEach((m) => add(m[2], base));
  if (path.endsWith(".html")) {
    each(/<(?:script|img|source|iframe)\b[^>]*?\ssrc=(["'])(.+?)\1/g);
    each(/<(?:link|a)\b[^>]*?\shref=(["'])([^"'#].*?)\1/g);
  }
  if (path.endsWith(".css")) {
    each(/url\(\s*(["']?)([^"')]+)\1\s*\)/g);
    each(/@import\s+(["'])([^"']+)\1/g);
  }
  if (path.endsWith(".webmanifest")) {
    const manifest = JSON.parse(text);
    for (const name of [manifest.start_url, ...(manifest.icons ?? []).map((icon) => icon.src)]) if (name) add(name);
  }
  if (path.endsWith(".js")) {
    // Comments and printed code name modules too; those lines start with // or *, or stand in a template or a string.
    const code = text.replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");
    each(/^\s*(?:import|export)\b[^;"'`]*?\bfrom\s*(["'])(\.[^"']+)\1/gm);
    each(/^\s*import\s*(["'])(\.[^"']+)\1/gm);
    for (const m of code.matchAll(/\bimport\(\s*(["'`])(\.[^"'`$]+)\1\s*[,)]/g)) add(m[2]);
    for (const m of code.matchAll(/\bnew URL\(\s*(["'`])([^"'`$]+)\1,\s*import\.meta\.url\s*\)/g)) add(m[2]);
    // Without import.meta.url these are looked up from the page, which is in web/ itself.
    for (const m of code.matchAll(/\b(?:new (?:Shared)?Worker|fetch|serviceWorker\.register)\(\s*(["'`])([^"'`$]+)\1/g)) add(m[2], "");
  }
  return found;
}

/** What is wrong between web/ (path -> text), and sw_protocols.json: lists of what is missing, by kind. */
function faults(files, protocols) {
  const sw = files.get("sw.js");
  const listed = [...sw.match(/const ASSETS = \[([\s\S]*?)\n\];/)[1].matchAll(/^\s*"([^"]+)",?/gm)].map((m) => m[1]);
  const assets = new Set(listed.map((path) => (path === "./" ? "index.html" : path)));
  const protocol = Number(sw.match(/const PROTOCOL = (\d+);/)[1]);
  const names = new Map([...files].filter(([path]) => path !== "sw.js").map(([path, text]) => [path, named(path, text)]));
  // From the pages (index.html, and those opened by their own address) and what sw.js itself reads, everything they lead to.
  const readBySw = [...sw.slice(sw.indexOf("\n];", sw.indexOf("const ASSETS"))).matchAll(/"([\w./-]+\.\w+)"/g)].map((m) => m[1]);
  const reached = new Set([...files.keys()].filter((path) => path.endsWith(".html") || readBySw.includes(path)));
  for (const path of reached) for (const name of names.get(path) ?? []) if (files.has(name)) reached.add(name);
  const recorded = Object.keys(protocols).filter((key) => /^\d+$/.test(key)).map(Number).sort((a, b) => a - b);
  const same = (a, b) => JSON.stringify(protocols[a]) === JSON.stringify(protocols[b]);
  const onDemand = (path) => path.startsWith(ON_DEMAND);
  const asked = new Set(laterParts.flatMap((path) => names.get(path) ?? []));
  return {
    unlisted: [...files.keys()].filter((path) => path !== "sw.js" && !assets.has(path) && !onDemand(path)),
    listedOnDemand: listed.filter(onDemand),
    unasked: [...files.keys()].filter((path) => onDemand(path) && !asked.has(path)),
    packed: listed.filter((path) => /\.(?:t?gz|svgz|br|zst|z|bz2|xz)$/i.test(path)),
    gone: [...assets].filter((path) => !files.has(path)),
    twice: listed.filter((path, k) => listed.indexOf(path) !== k),
    dangling: [...names].flatMap(([path, list]) => list.filter((name) => !files.has(name)).map((name) => `${path} names ${name}`)),
    namedUnlisted: [...names].flatMap(([path, list]) => list.filter((name) => files.has(name) && name !== "sw.js" && !assets.has(name) && !(onDemand(name) && laterParts.includes(path))).map((name) => `${path} names ${name}`)),
    unused: [...assets].filter((path) => !reached.has(path) && !(path.endsWith("_LICENSE.txt") && [...reached].some((other) => other !== "sw.js" && files.get(other).includes(path)))),
    otherList: JSON.stringify(protocols[protocol]) !== JSON.stringify(listed),
    notNewest: protocol !== recorded.at(-1),
    sameAsBefore: recorded.filter((n, k) => k > 0 && same(n, recorded[k - 1])),
    otherProtocol: [...files].filter(([path, text]) => path.endsWith(".js") && /serviceWorker\.register\(|const OFFLINE_PROTOCOL/.test(text) && Number(text.match(/const OFFLINE_PROTOCOL = (\d+);/)?.[1]) !== protocol).map(([path]) => path),
  };
}

const web = join(root, "web");
const list = (dir, prefix = "") => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? list(join(dir, name), `${prefix}${name}/`) : [`${prefix}${name}`]));
const files = new Map(list(web).map((path) => [path, /\.(?:html|css|js|webmanifest)$/.test(path) ? readFileSync(join(web, path), "utf8") : ""]));
const protocols = JSON.parse(readFileSync(join(root, "tools/fixtures/sw_protocols.json"), "utf8"));

let failures = 0;
const check = (what, actual, wanted) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: got ${JSON.stringify(actual)}, want ${JSON.stringify(wanted)}`}`);
};
const found = faults(files, protocols);
const large = [...files.keys()].filter((path) => path.startsWith(ON_DEMAND)).length;
check(`every file of web/ is in the offline list (${files.size - 1 - large} files), but those of ${ON_DEMAND} (${large})`, [found.unlisted, found.listedOnDemand], [[], []]);
check(`every file of ${ON_DEMAND} is one that a later part of patworks.js names`, found.unasked, []);
check("every file of the list is in web/, once", [found.gone, found.twice], [[], []]);
check("no file of the list has a name that servers send as packed", found.packed, []);
check("every file a page, module, worker or style sheet names exists", found.dangling, []);
check(`... and is in the list, or of ${ON_DEMAND} and named by such a part`, found.namedUnlisted, []);
check("every file of the list is a page, or one that a page leads to", found.unused, []);
check("the list is the one recorded for sw.js's PROTOCOL (a new list needs a new protocol)", found.otherList, false);
check("that protocol is the newest recorded, and no protocol repeats the list before it", [found.notNewest, found.sameAsBefore], [false, []]);
check("every page that registers the worker asks for that protocol", found.otherProtocol, []);

// Each fault, put into a copy, must be found.
const PROTOCOL = Number(files.get("sw.js").match(/const PROTOCOL = (\d+);/)[1]);
const spoil = (path, change) => new Map(files).set(path, change(files.get(path) ?? ""));
const listing = (path) => spoil("sw.js", (text) => text.replace('  "app.js",\n', `  "app.js",\n  "${path}",\n`));
const planted = {
  "a new file, not listed": [() => faults(new Map(files).set("new-card.js", ""), protocols).unlisted, ["new-card.js"]],
  "a new file of data, not listed": [() => faults(new Map(files).set("data/new.csv", "").set("data/on-demand.csv", ""), protocols).unlisted, ["data/new.csv", "data/on-demand.csv"]],
  "a file of data/on-demand/ in the list": [() => faults(listing(`${ON_DEMAND}new.csv`).set(`${ON_DEMAND}new.csv`, ""), protocols).listedOnDemand, [`${ON_DEMAND}new.csv`]],
  "a file of data/on-demand/ that nothing asks for": [() => faults(new Map(files).set(`${ON_DEMAND}new.csv`, ""), protocols).unasked, [`${ON_DEMAND}new.csv`]],
  "a file of data/on-demand/ that a page starts with": [
    () => faults(new Map(spoil("app.js", (t) => `${t}\nfetch("data/on-demand/new.csv");\n`)).set(`${ON_DEMAND}new.csv`, ""), protocols).namedUnlisted,
    [`app.js names ${ON_DEMAND}new.csv`],
  ],
  "a file of data/on-demand/ that is asked for and not there": [
    () => faults(spoil("example-studies.js", (t) => `${t}\nnew URL("./data/on-demand/ghost.csv", import.meta.url);\n`), protocols).dangling,
    [`example-studies.js names ${ON_DEMAND}ghost.csv`],
  ],
  "a listed file that is not there": [() => faults(listing("ghost.js"), protocols).gone, ["ghost.js"]],
  "a module imported that is not there": [() => faults(spoil("app.js", (t) => `import { x } from "./ghost.js";\n${t}`), protocols).dangling, ["app.js names ghost.js"]],
  "a card loaded later that is not there": [() => faults(spoil("app.js", (t) => `${t}\nconst card = import("./ghost-card.js");\n`), protocols).dangling, ["app.js names ghost-card.js"]],
  "a worker that is not there": [() => faults(spoil("monitor.js", (t) => `${t}\nnew Worker(new URL("./ghost-worker.js", import.meta.url));\n`), protocols).dangling, ["monitor.js names ghost-worker.js"]],
  "names in single quotes and in backquotes": [
    () => faults(spoil("app.js", (t) => `import { x } from './ghost1.js';\n${t}\nimport('./ghost2.js');\nimport(\`./ghost3.js\`);\nnew Worker('ghost4.js');\nnew URL(\`./ghost5.js\`, import.meta.url);\n`), protocols).dangling,
    [1, 2, 3, 5, 4].map((n) => `app.js names ghost${n}.js`),
  ],
  "a script tag in single quotes": [() => faults(spoil("index.html", (t) => t.replace("</head>", "<script src='ghost.js'></script></head>")), protocols).dangling, ["index.html names ghost.js"]],
  "a script tag for a file not listed": [
    () => faults(new Map(spoil("index.html", (t) => t.replace("</head>", '<script type="module" src="late.js"></script></head>'))).set("late.js", ""), protocols).namedUnlisted,
    ["index.html names late.js"],
  ],
  "a listed file that is packed": [() => faults(listing("data/new.csv.gz").set("data/new.csv.gz", ""), protocols).packed, ["data/new.csv.gz"]],
  "a licence text whose place no file tells": [() => faults(spoil("example-studies.js", (t) => t.replaceAll("CHEMOTOOLS_LICENSE.txt", "")), protocols).unused, ["data/CHEMOTOOLS_LICENSE.txt"]],
  "a listed file nothing leads to": [() => faults(listing("orphan.js").set("orphan.js", ""), protocols).unused, ["orphan.js"]],
  "a new list under the old protocol": [() => faults(listing("new-card.js").set("new-card.js", ""), protocols).otherList, true],
  "a new protocol that is not recorded": [() => faults(spoil("sw.js", (t) => t.replace(`const PROTOCOL = ${PROTOCOL};`, `const PROTOCOL = ${PROTOCOL + 1};`)), protocols).otherList, true],
  "a protocol recorded and not used": [() => faults(files, { ...protocols, [PROTOCOL + 1]: ["./"] }).notNewest, true],
  "a protocol that repeats the list before it": [() => faults(files, { ...protocols, [PROTOCOL + 1]: protocols[PROTOCOL] }).sameAsBefore, [PROTOCOL + 1]],
  "a page that asks for an older protocol": [() => faults(spoil("monitor.js", (t) => t.replace(`OFFLINE_PROTOCOL = ${PROTOCOL};`, `OFFLINE_PROTOCOL = ${PROTOCOL - 1};`)), protocols).otherProtocol, ["monitor.js"]],
};
for (const [what, [find, wanted]] of Object.entries(planted)) check(`caught: ${what}`, find(), wanted);

// tools/new_protocol.mjs changes every place together, and never a list that browsers have.
{
  const now = { sw: files.get("sw.js"), app: files.get("app.js"), monitor: files.get("monitor.js"), protocols };
  /** The faults left with the new files there, imported by app.js. */
  const left = ({ sw, app, monitor, protocols }, added) => {
    const text = added.map((path) => `import("./${path}");\n`).join("");
    const found = faults(new Map([...files, ["sw.js", sw], ["app.js", app + text], ["monitor.js", monitor], ...added.map((path) => [path, ""])]), protocols);
    return Object.entries(found).filter(([, is]) => (Array.isArray(is) ? is.length : is)).map(([kind]) => kind);
  };
  const said = (...args) => {
    try {
      return withFiles(...args).number;
    } catch (error) {
      return error.message.replace(/\d+/g, "N");
    }
  };
  const added = ["robust.js", "robust-view.js", "new-card.js"];
  const next = withFiles(now, { files: added, news: "a trial", published: PROTOCOL });
  check("new_protocol.mjs: a new number stands in every place, with nothing left to do", [next.number, protocolOf(next.sw), left(next, added)], [PROTOCOL + 1, PROTOCOL + 1, []]);
  check("... and the published list is as it was", JSON.stringify(next.protocols[PROTOCOL]) === JSON.stringify(protocols[PROTOCOL]), true);
  const joined = withFiles(now, { files: added, published: PROTOCOL - 1 });
  check("... files join a number that is not published", [joined.number, left(joined, added)], [PROTOCOL, []]);
  const list = assetsOf(joined.sw);
  check("... those of a family under its line, another before the families", [list.indexOf("robust-view.js") - list.indexOf("robust.js"), joined.sw.includes('  // ---- robust\n  "robust.js",\n  "robust-view.js",\n'), joined.sw.includes('  "new-card.js",\n  // ---- envelope\n')], [1, true, true]);
  check("... two families' files, added one after the other, in either order, give one list", assetsOf(withFiles(withFiles(now, { files: ["svm.js"], published: 0 }), { files: ["maps.js"], published: 0 }).sw), assetsOf(withFiles(withFiles(now, { files: ["maps.js"], published: 0 }), { files: ["svm.js"], published: 0 }).sw));
  const other = withFiles({ ...now, sw: joined.sw }, { published: PROTOCOL - 1 }); // (as after a merge: sw.js has the lines, the record does not)
  check("... after a merge the list of sw.js is recorded", other.protocols[PROTOCOL], assetsOf(joined.sw));
  check("... a file for a published number is refused, and so is a new number before the last one is published", [said(now, { files: added, published: PROTOCOL }), said(now, { files: added, news: "a trial", published: PROTOCOL - 1 })], [
    `Protocol N is published: its list of files never changes. Give the new files a new number: node tools/new_protocol.mjs --new "what is new" ${added.join(" ")}`,
    "Protocol N is not published yet (origin/main has N), so files added now belong to it: leave out --new.",
  ]);
}

// ---------------------------------------------------------------- the time of a correction
// A lock says only when it was made, so a correction of the engine (CORRECTIONS of web/analysis.js) must not say that it was published
// earlier than it is: until it is on main, its time is still to come. (Without origin/main, as in a checkout of one commit, there is nothing to compare with.)
{
  const timesOf = (source) => [.../const CORRECTIONS = \[[\s\S]*?\n\];/.exec(source)?.[0].matchAll(/\{ at: "([^"]+)"/g) ?? []].map(([, at]) => at);
  const passed = (source, published, now) => timesOf(source).filter((at) => !published.includes(at) && Date.parse(at) <= now);
  const made = (...times) => `const CORRECTIONS = [\n${times.map((at) => `  { at: "${at}", builds: [] },\n`).join("")}];\n`;
  const noon = Date.parse("2026-12-28T12:00:00Z");
  check("caught: a correction that is not on main and whose time has passed", [["2026-12-28T11:00:00Z"], ["2026-12-28T13:00:00Z"], []].map((more) => passed(made("2026-12-24T13:57:34Z", ...more), made("2026-12-24T13:57:34Z"), noon)), [["2026-12-28T11:00:00Z"], [], []]);
  let published = null;
  try {
    published = execFileSync("git", ["show", "origin/main:web/analysis.js"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    console.log("     (no origin/main here: the times of the corrections are not compared with it)");
  }
  check("the times of the corrections are read", timesOf(files.get("analysis.js")).length >= 2, true);
  if (published !== null) check("a correction that is not on main yet has a time still to come: before publishing set `at` in CORRECTIONS of web/analysis.js a little later than the push", passed(files.get("analysis.js"), published, Date.now()), []);
}

// ---------------------------------------------------------------- the copy is never lost

const RUNS = 400;
const now = files.get("sw.js");
const at17 = execFileSync("git", ["show", "563156d:web/sw.js"], { cwd: root, encoding: "utf8" });
const old = (tag) => siteOf(tag, { sw: at17, protocol: 17 });
const mine = (tag, { sw = now, protocol = 19, more = [], stamp = stampedBuild } = {}) => siteOf(tag, { sw: stampedWorker(sw, Boolean(stamp)), protocol, more, stamp });
/** The faults of `runs` orders, each once; those of the worker of 17 (which cannot be changed) only if asked for. */
async function orders(versions, options = {}, { earlier = false, runs = RUNS } = {}) {
  const found = new Set();
  for (let seed = 1; seed <= runs; seed++) for (const fault of (await runOrder({ versions, seed, ...options })).faults) if (earlier || !fault.endsWith(EARLIER)) found.add(fault);
  return [...found].sort();
}
const MIXED = "the active worker answers from files of two versions";
const more = { protocol: 19, more: ["stages.js"] };
check(`${RUNS} orders, a version with the same files`, await orders([mine("A"), mine("B")]), []);
check(`${RUNS} orders, two versions with more files each`, await orders([mine("A"), mine("B", more), mine("C", { protocol: 20, more: ["stages.js", "library.js"] })]), []);
// (Set back while a version is fetched, it can keep the earlier version's whole copy until the next visit.)
const butClock = (found) => found.filter((fault) => fault !== "a copy replaced by one of an earlier version");
// The files of data/on-demand/ are neither listed nor stamped: if they were stamped, no copy would ever be whole.
const withLarge = (stamp) => ["A", "B"].map((tag) => mine(tag, { more: [`${ON_DEMAND}large.csv.gz`], ...(stamp ? { stamp } : {}) }));
check(`${RUNS} orders, two versions with a large file that no copy has`, await orders(withLarge()), []);
check(`${RUNS} orders, the device's clock set forward and back`, butClock(await orders([mine("A"), mine("B", more)], { clock: true })), []);
check(`${RUNS} orders, after the worker of protocol 17, the same files`, await orders([old("A"), mine("B", { protocol: 17 })]), []);
check(`${RUNS} orders, after the worker of protocol 17, two versions with more files`, await orders([old("A"), mine("B", more), mine("C", more)]), []);
check(`${RUNS} orders, after the worker of protocol 17, the server giving some files of that version`, await orders([old("A"), mine("B")], { stale: 0.3 }), []);
// (web/ served as it is in the repository: only the engine's files are held together.)
check(`${RUNS} orders, two versions whose files were not stamped`, (await orders([mine("A", { stamp: null }), mine("B", { stamp: null })])).filter((fault) => !fault.endsWith("files of two versions")), []);
// One file fewer, and one under another name; the worker before is slow, or the server still gives some files of the version before.
const had = { more: ["bench.js"] };
const renamed = { protocol: 19, more: ["kernel.js"] };
check(`${RUNS} orders, a version with a file renamed, after a slow worker`, await orders([mine("A", had), mine("B", renamed)], { slow: true }), []);
check(`${RUNS} orders, a version without a file, the server giving some files of the version before`, await orders([mine("A", had), mine("B", { protocol: 19 })], { stale: 0.15 }), []);
check(`${RUNS} orders, now and then no storage left`, await orders([mine("A"), mine("B", more), mine("C", { protocol: 20, more: ["stages.js", "library.js"] })], { full: 0.03 }), []);
check(`${RUNS} orders, a version taken back: the files before it again, with this sw.js`, await orders([mine("A"), mine("B", more), mine("D")]), []);
// Without locks (Safari before 15.4) there can be a third copy for a moment, or an unfinished one left; the last complete one still never goes.
const without = (found) => found.filter((fault) => !["more than two complete copies", "in the end not one copy of the last version"].includes(fault));
check(`${RUNS} orders, a browser without locks: always a complete copy`, without(await orders([mine("A"), mine("B", more)], { locks: false })), []);
check(`${RUNS} orders, a browser without locks, a file renamed, after a slow worker`, without(await orders([mine("A", had), mine("B", renamed)], { locks: false, slow: true })), []);

// (Fetched in the same millisecond, neither version is known as the later one, and the earlier one's whole copy may stay until the next visit.)
const atOnce = { locks: false, instant: true, full: 0.1 };
const butTies = (found) => butClock(without(found));
check(`${3 * RUNS} orders, a browser without locks, many steps in one millisecond, now and then no storage left`, butTies(await orders([mine("A"), mine("B")], atOnce, { runs: 3 * RUNS })), []);
for (const [protocol, commit] of [[19, "8cadb75"], [20, "6dedbb6"]]) {
  const worker = { sw: execFileSync("git", ["show", `${commit}:web/sw.js`], { cwd: root, encoding: "utf8" }), protocol };
  check(`${RUNS} orders, after the worker published with protocol ${protocol}, a version with more files`, await orders([mine("A", worker), mine("B", { protocol: 21, more: ["stages.js"] })]), []);
  check(`... and in a browser without locks, many steps in one millisecond`, butTies(await orders([mine("A", worker), mine("B", { protocol: 21, more: ["stages.js"] })], { locks: false, instant: true })), []);
}

// The same orders find what was wrong up to protocol 17, and each rule of sw.js taken out.
const caught = async (what, versions, wanted, options, runs = RUNS) => {
  const all = await orders(versions, options, { earlier: true, runs });
  check(`caught: ${what}`, wanted.filter((fault) => !all.includes(fault)), []);
};
const swWithout = (from, to = "") => {
  if (now.split(from).length !== 2) throw new Error(`sw.js no longer has ${JSON.stringify(from)} once: change tools/check_offline.mjs with it.`);
  return { sw: now.replace(from, () => to) };
};
const both = (spoilt) => [mine("A", spoilt), mine("B", spoilt)];
const NONE = "no complete copy that the active worker uses";
const stampAll = (files) => {
  const { files: engine, site } = JSON.parse(stampedBuild(files));
  const large = [...files.keys()].filter((path) => path.startsWith(ON_DEMAND)).map((path) => [path, createHash("sha256").update(files.get(path)).digest("hex")]);
  return JSON.stringify({ files: engine, site: { ...site, ...Object.fromEntries(large) } });
};
await caught("a file of data/on-demand/ stamped with the others", withLarge(stampAll), ["the first visit saved no copy"], {}, 10);
await caught("two workers of protocol 17 delete each other's copy, and mix versions", [old("A"), old("B")], [NONE + EARLIER, MIXED + EARLIER]);
await caught("copies under the names the worker of 17 deletes", [old("A"), mine("B", swWithout('const PREFIX = "patworks-online:version:"', 'const PREFIX = "patworks-online:copy:"'))], [NONE + EARLIER]);
await caught("a copy deleted because it is not one's own", both(swWithout("  await tidy();\n  return time;", "  for (const other of await copies()) if (other !== name) await caches.delete(other);\n  return time;")), [NONE], { locks: false });
await caught("two workers that store at once", both(swWithout('navigator.locks.request("patworks-online:offline-copy", run)', "run()")), [NONE]);
await caught("two workers without locks that give their copies the same name", both(swWithout("(navigator.locks ? time : time.replace(", "(true ? time : time.replace(")), [NONE], atOnce, 3 * RUNS);
await caught("an update installed without a copy of its own", [old("A"), mine("B", swWithout("        await tellPages(error);\n        throw error;\n"))], ["offline, no answer for a file"]);
await caught("no hashes published with the files", both({ stamp: null }), [MIXED]);
await caught("a build.json without hashes, taken by a worker published with them", [old("A"), mine("B", swWithout("if (STAMPED && !site) throw", "if (false) throw"))], [MIXED], { stale: 0.3 });
await caught("a slow refresh of the version before, stored last", both(swWithout("const later = at < newest && newest <= now;", "const later = false;")), ["a copy replaced by one of an earlier version"]);
await caught(
  "the time taken before the copies are looked at, without locks",
  ((spoilt) => [mine("A", { ...spoilt, ...had }), mine("B", { ...spoilt, ...renamed })])(swWithout("  const copy = await currentCopy();\n  const now = new Date().toISOString();", "  const now = new Date().toISOString();\n  const copy = await currentCopy();")),
  ["a copy replaced by one of an earlier version"],
  { locks: false, slow: true },
);
await caught(
  "a later version's copy judged by the list of the worker before",
  ((spoilt) => [mine("A", { ...spoilt, ...had }), mine("B", { ...spoilt, ...renamed })])(swWithout("if (whole ? later || there === manifest : later && !(await missingFiles(copy)).length) return newest;", "if ((later || (whole && there === manifest)) && !(await missingFiles(copy)).length) return newest;")),
  ["a copy replaced by one of an earlier version"],
  { slow: true },
);
await caught(
  "a file the version no longer has, saved with it",
  ((spoilt) => [mine("A", { ...spoilt, ...had }), mine("B", { ...spoilt, protocol: 19 })])(swWithout("...(site ? bodies.keys() : [])")),
  [MIXED],
  { stale: 0.15 },
  3 * RUNS,
);
await caught("an update that cannot be saved and says nothing", both(swWithout("        await tellPages(error);\n")), ["a new version could not be saved, and no page is told why"]);
await caught("a message to the pages of other sites", both(swWithout("if (page.url.startsWith(self.registration.scope)) ")), ["a page of another site got a message"]);
await caught("a version taken back with the sw.js of protocol 17", [mine("A"), old("D")], ["in the end not one copy of the last version"]);
await caught("a copy named by a clock that was set back", both(swWithout("const time = at > newest ? at : new Date(Date.parse(newest) + 1).toISOString();", "const time = at;")), ["in the end not one copy of the last version"], { clock: true });

if (failures) {
  console.error(`${failures} check(s) failed. After adding a file to web/: node tools/new_protocol.mjs (its first lines say how). After removing one: take it out of ASSETS in web/sw.js, then the same.`);
  process.exit(1);
}
console.log("Offline list and offline copy checks passed.");
