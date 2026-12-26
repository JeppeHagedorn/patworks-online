#!/usr/bin/env node
// Writes into web/pkg/build.json which files the published version consists
// of: `site`, the SHA-256 of every file of web/ but sw.js and build.json
// itself. The service worker holds each offline copy to it (sw.js,
// checkBuild), so files of two versions are never one copy. The files of
// ON_DEMAND are not in it: no offline copy has them, and one that lacks a file
// of `site` is refused. (What loads such a file knows its SHA-256.) It is written
// where the page is tested and published (.github/workflows/pages.yml), not
// in the repository: there every change to web/ would change it too, and two
// branches would never merge. Without it only the engine's files are held to
// their hashes. It also tells sw.js that it was done (STAMPED), so that the
// published worker takes no build.json without `site`: that is one of protocol
// 17, from a cache on the way. Whoever publishes web/ in another way runs it
// first.
//
//   node tools/stamp_build.mjs            # write it
//   node tools/stamp_build.mjs --check    # fail unless it is there and true

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BUILD = "pkg/build.json";
/** The folder of web/ for large files that are published, and fetched only when a script asks for one; the offline copy never has them. */
export const ON_DEMAND = "data/on-demand/";

/** The text of build.json with `site`, for the files of a version (a map: path in web/ -> its bytes). */
export function stampedBuild(files) {
  const site = Object.fromEntries(
    [...files.keys()]
      .filter((path) => path !== "sw.js" && path !== BUILD && !path.startsWith(ON_DEMAND))
      .sort()
      .map((path) => [path, createHash("sha256").update(files.get(path)).digest("hex")]),
  );
  return `${JSON.stringify({ files: JSON.parse(files.get(BUILD)).files, site }, null, 1)}\n`;
}

/** The text of sw.js that says whether build.json has `site`. */
export function stampedWorker(text, stamped = true) {
  const mark = /^const STAMPED = (?:true|false);$/m;
  if (!mark.test(text)) throw new Error("web/sw.js no longer has const STAMPED on a line of its own: change tools/stamp_build.mjs with it.");
  return text.replace(mark, `const STAMPED = ${stamped};`);
}

/** Every file of a folder: a map from its path in it to its bytes. */
export function filesOf(folder, prefix = "") {
  const found = readdirSync(folder).map((name) => [join(folder, name), `${prefix}${name}`]);
  return new Map(found.flatMap(([path, name]) => (statSync(path).isDirectory() ? [...filesOf(path, `${name}/`)] : [[name, readFileSync(path)]])));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const web = fileURLToPath(new URL("../web", import.meta.url));
  const files = filesOf(web);
  const wanted = { [BUILD]: stampedBuild(files), "sw.js": stampedWorker(files.get("sw.js").toString()) };
  if (!process.argv.includes("--check")) for (const [path, text] of Object.entries(wanted)) writeFileSync(join(web, path), text);
  else if (Object.entries(wanted).some(([path, text]) => files.get(path).toString() !== text)) {
    console.error("web/pkg/build.json does not name the files of web/ as they are, or web/sw.js does not say that it does (STAMPED): run node tools/stamp_build.mjs, and publish web/ as it is then.");
    process.exit(1);
  }
  console.log(`${Object.keys(JSON.parse(wanted[BUILD]).site).length} files of web/ ${process.argv.includes("--check") ? "are as" : "written into"} web/${BUILD}${process.argv.includes("--check") ? " says" : ""}.`);
}
