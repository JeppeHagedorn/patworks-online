#!/usr/bin/env node
// Writes into web/pkg/build.json which files the published version consists
// of: `site`, the SHA-256 of every file of web/ but sw.js and build.json
// itself. The service worker holds each offline copy to it (sw.js,
// checkBuild), so files of two versions are never one copy. It is written
// where the page is tested and published (.github/workflows/pages.yml), not
// in the repository: there every change to web/ would change it too, and two
// branches would never merge. Without it only the engine's files are held to
// their hashes. Whoever publishes web/ in another way runs it first.
//
//   node tools/stamp_build.mjs            # write it
//   node tools/stamp_build.mjs --check    # fail unless it is there and true

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BUILD = "pkg/build.json";

/** The text of build.json with `site`, for the files of a version (a map: path in web/ -> its bytes). */
export function stampedBuild(files) {
  const site = Object.fromEntries(
    [...files.keys()]
      .filter((path) => path !== "sw.js" && path !== BUILD)
      .sort()
      .map((path) => [path, createHash("sha256").update(files.get(path)).digest("hex")]),
  );
  return `${JSON.stringify({ files: JSON.parse(files.get(BUILD)).files, site }, null, 1)}\n`;
}

/** Every file of a folder: a map from its path in it to its bytes. */
export function filesOf(folder, prefix = "") {
  const found = readdirSync(folder).map((name) => [join(folder, name), `${prefix}${name}`]);
  return new Map(found.flatMap(([path, name]) => (statSync(path).isDirectory() ? [...filesOf(path, `${name}/`)] : [[name, readFileSync(path)]])));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const web = fileURLToPath(new URL("../web", import.meta.url));
  const files = filesOf(web);
  const text = stampedBuild(files);
  if (!process.argv.includes("--check")) writeFileSync(join(web, BUILD), text);
  else if (files.get(BUILD).toString() !== text) {
    console.error("web/pkg/build.json does not name the files of web/ as they are: run node tools/stamp_build.mjs, and publish web/ as it is then.");
    process.exit(1);
  }
  console.log(`${files.size - 2} files of web/ ${process.argv.includes("--check") ? "are as" : "written into"} web/${BUILD}${process.argv.includes("--check") ? " says" : ""}.`);
}
