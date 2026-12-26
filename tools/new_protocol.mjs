#!/usr/bin/env node
// The number of the offline copy (the "protocol" of web/sw.js) and the list of
// files saved under it, kept the same in every place they stand: ASSETS and
// PROTOCOL in web/sw.js, OFFLINE_PROTOCOL in web/app.js and web/monitor.js, and
// tools/fixtures/sw_protocols.json. Paths are as in web/ ("envelope.js",
// "pkg/patworks_more.js").
//
//   node tools/new_protocol.mjs file...
//       A branch that adds files to web/: they join the list of the present
//       number, if that number is not published yet; a published list never
//       changes (a browser that has it would not fetch the new file), so then
//       this is refused, and it takes a new number:
//   node tools/new_protocol.mjs --new "what is new" file...
//       The next number, with the list as it is and the files given.
//   node tools/new_protocol.mjs
//       After a merge: sw.js holds the lines of both branches, and its list is
//       recorded under the present number. (node tools/after_merge.mjs does it.)
//
// Published is what origin/main has (git show origin/main:web/sw.js: fetch it
// first), or the number of --published N. A file goes under the comment line of
// its family in ASSETS ("// ---- robust" for robust.js, robust-view.js, or any
// file with --family robust), so that branches of two families do not meet in
// the same lines; one of no family goes after the last file before them.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const LIST = /(const ASSETS = \[\n)([\s\S]*?)(\n\];)/;
const NUMBER = /const PROTOCOL = (\d+);/;
const PAGE_NUMBER = /const OFFLINE_PROTOCOL = (\d+);/;

export const protocolOf = (sw) => Number(NUMBER.exec(sw)[1]);
export const assetsOf = (sw) => [...LIST.exec(sw)[2].matchAll(/^\s*"([^"]+)",?/gm)].map((m) => m[1]);

/** `lines` of ASSETS with `file` in its place. */
function placed(lines, file, family) {
  const marks = lines.flatMap((line, i) => (/^ {2}\/\/ ---- \w+$/.test(line) ? [[line.slice(10), i]] : []));
  const name = family ?? marks.map(([mark]) => mark).find((mark) => new RegExp(`^${mark}\\b`).test(file));
  let at;
  if (file.startsWith("pkg/") && !family) at = lines.indexOf('  "pkg/build.json",') - 1;
  else if (name) {
    at = marks.find(([mark]) => mark === name)?.[1];
    if (at === undefined) throw new Error(`ASSETS in web/sw.js has no line "// ---- ${name}". It has: ${marks.map(([mark]) => mark).join(", ")}.`);
    while (/^ {2}"/.test(lines[at + 1] ?? "")) at++;
  } else at = marks.length ? marks[0][1] - 1 : lines.length - 1;
  return lines.toSpliced(at + 1, 0, `  "${file}",`);
}

/**
 * The texts { sw, app, monitor } and the recorded lists `protocols`, changed
 * (new values; nothing is written). `published`: the number that browsers have.
 */
export function withFiles({ sw, app, monitor, protocols }, { files = [], news = null, published, family = null }) {
  const before = protocolOf(sw);
  if (news === null && before <= published) {
    const same = JSON.stringify(protocols[before]) === JSON.stringify(assetsOf(sw));
    if (!files.length && same) return { sw, app, monitor, protocols, number: before };
    throw new Error(`Protocol ${before} is published: its list of files never changes. Give the new files a new number: node tools/new_protocol.mjs --new "what is new" ${files.join(" ") || "file..."}`);
  }
  if (news !== null && before > published) throw new Error(`Protocol ${before} is not published yet (origin/main has ${published}), so files added now belong to it: leave out --new.`);
  const number = news === null ? before : before + 1;
  let lines = LIST.exec(sw)[2].split("\n");
  for (const file of files) if (!assetsOf(sw).includes(file)) lines = placed(lines, file, family);
  let text = sw.replace(LIST, (_, open, _lines, close) => `${open}${lines.join("\n")}${close}`);
  if (news !== null) text = text.replace(NUMBER, () => `const PROTOCOL = ${number};`).replace(/\nconst PROTOCOL = /, () => `\n// ${number}: ${news.replace(/\.?$/, ".")}\nconst PROTOCOL = `);
  const list = assetsOf(text);
  if (new Set(list).size !== list.length) throw new Error(`ASSETS in web/sw.js names a file twice: ${list.filter((file, i) => list.indexOf(file) !== i).join(", ")}.`);
  const page = (t) => t.replace(PAGE_NUMBER, () => `const OFFLINE_PROTOCOL = ${number};`);
  return { sw: text, app: page(app), monitor: page(monitor), protocols: { ...protocols, [number]: list }, number };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const paths = { sw: "web/sw.js", app: "web/app.js", monitor: "web/monitor.js", protocols: "tools/fixtures/sw_protocols.json" };
  try {
    const [files, options] = [[], {}];
    for (let args = process.argv.slice(2); args.length; ) {
      const arg = args.shift();
      if (["--new", "--published", "--family"].includes(arg)) {
        if (!args.length) throw new Error(`${arg} needs a value.`);
        options[arg.slice(2)] = args.shift();
      } else if (arg.startsWith("-")) throw new Error(`There is no option ${arg}: --new "what is new", --published N, --family name.`);
      else files.push(arg.replace(/^web\//, ""));
    }
    for (const file of files) if (!existsSync(`${root}web/${file}`)) throw new Error(`There is no file web/${file}.`);
    let published = Number(options.published);
    if (!options.published) {
      try {
        published = protocolOf(execFileSync("git", ["show", "origin/main:web/sw.js"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
      } catch {
        throw new Error("There is no origin/main here to read the published number from: git fetch origin main, or give it with --published N.");
      }
    }
    const read = (path) => readFileSync(root + path, "utf8");
    const recorded = read(paths.protocols);
    const now = { sw: read(paths.sw), app: read(paths.app), monitor: read(paths.monitor), protocols: JSON.parse(recorded) };
    const { number, ...next } = withFiles(now, { files, news: options.new ?? null, published, family: options.family ?? null });
    const written = Object.entries(paths).filter(([key, path]) => {
      const text = key === "protocols" ? `${JSON.stringify(next.protocols, null, 1)}\n` : next[key];
      if (text === read(path)) return false;
      writeFileSync(root + path, text);
      return true;
    });
    console.log(`Protocol ${number}, ${next.protocols[number].length} files. ${written.length ? `Changed: ${written.map(([, path]) => path).join(", ")}.` : "Nothing to change."}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
