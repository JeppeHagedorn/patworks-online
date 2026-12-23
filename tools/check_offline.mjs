#!/usr/bin/env node
// The offline copy holds every file the page can ask for. Needs no browser:
//   - what web/ holds is what sw.js lists (ASSETS), sw.js itself left out;
//   - what the pages, modules, workers and style sheets of web/ name (script,
//     link, import, new Worker, new URL, fetch, url(), the manifest's icons)
//     exists and is listed, and every listed file is a page or something a
//     page leads to (or sw.js reads), so nothing is saved for no reason;
//   - the list is the one recorded for its protocol (sw.js PROTOCOL,
//     tools/fixtures/sw_protocols.json), the protocol is the newest recorded,
//     each protocol's list differs from the one before, and every page that
//     registers the worker asks for that protocol (OFFLINE_PROTOCOL).
// A file added to web/ and forgotten in one of them fails here, by name.
//
//   node tools/check_offline.mjs

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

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
  return {
    unlisted: [...files.keys()].filter((path) => path !== "sw.js" && !assets.has(path)),
    gone: [...assets].filter((path) => !files.has(path)),
    twice: listed.filter((path, k) => listed.indexOf(path) !== k),
    dangling: [...names].flatMap(([path, list]) => list.filter((name) => !files.has(name)).map((name) => `${path} names ${name}`)),
    namedUnlisted: [...names].flatMap(([path, list]) => list.filter((name) => files.has(name) && name !== "sw.js" && !assets.has(name)).map((name) => `${path} names ${name}`)),
    unused: [...assets].filter((path) => !reached.has(path)),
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
check(`every file of web/ is in the offline list (${files.size - 1} files)`, found.unlisted, []);
check("every file of the list is in web/, once", [found.gone, found.twice], [[], []]);
check("every file a page, module, worker or style sheet names exists", found.dangling, []);
check("... and is in the list", found.namedUnlisted, []);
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
  "a listed file nothing leads to": [() => faults(listing("orphan.js").set("orphan.js", ""), protocols).unused, ["orphan.js"]],
  "a new list under the old protocol": [() => faults(listing("new-card.js").set("new-card.js", ""), protocols).otherList, true],
  "a new protocol that is not recorded": [() => faults(spoil("sw.js", (t) => t.replace(`const PROTOCOL = ${PROTOCOL};`, `const PROTOCOL = ${PROTOCOL + 1};`)), protocols).otherList, true],
  "a protocol recorded and not used": [() => faults(files, { ...protocols, [PROTOCOL + 1]: ["./"] }).notNewest, true],
  "a protocol that repeats the list before it": [() => faults(files, { ...protocols, [PROTOCOL + 1]: protocols[PROTOCOL] }).sameAsBefore, [PROTOCOL + 1]],
  "a page that asks for an older protocol": [() => faults(spoil("monitor.js", (t) => t.replace(`OFFLINE_PROTOCOL = ${PROTOCOL};`, `OFFLINE_PROTOCOL = ${PROTOCOL - 1};`)), protocols).otherProtocol, ["monitor.js"]],
};
for (const [what, [find, wanted]] of Object.entries(planted)) check(`caught: ${what}`, find(), wanted);

if (failures) {
  console.error(`${failures} check(s) failed. After adding or removing a file of web/: change ASSETS in web/sw.js, raise PROTOCOL there and OFFLINE_PROTOCOL in web/app.js and web/monitor.js by one, and record the new list under the new number in tools/fixtures/sw_protocols.json.`);
  process.exit(1);
}
console.log("Offline list checks passed.");
