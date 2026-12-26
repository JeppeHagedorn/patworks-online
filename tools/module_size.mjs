#!/usr/bin/env node
// The line of README.md with the size of the engine's third module, which
// grows with every family (docs/ADDING_A_FAMILY.md). tools/build.sh runs this
// at its end, so nobody writes the line; tools/after_merge.mjs takes away the
// conflict that two such lines make, and check_split.mjs holds it to the module.
//
//   node tools/module_size.mjs

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SIZE_LINE = /^The third module is (\d+) kB of WebAssembly \(.*$/m;

/** README's text with the size of the module in it; `sizes` in bytes. */
export function sized(readme, { module, gzipped, bindings }) {
  if (!SIZE_LINE.test(readme)) throw new Error('README.md has lost its line "The third module is ... kB of WebAssembly (...", in which tools/module_size.mjs writes the size of that module: put it back under "The families from wave 12 on".');
  const [m, g, b] = [module, gzipped, bindings].map((bytes) => Math.round(bytes / 1000));
  return readme.replace(SIZE_LINE, `The third module is ${m} kB of WebAssembly (${g} kB gzipped) and ${b} kB of bindings (written here by \`tools/build.sh\`).`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const input = readFileSync(`${root}web/pkg/patworks_more_bg.wasm`);
  const { status, stdout, error } = spawnSync("gzip", ["-9", "-c"], { input, maxBuffer: 1 << 28 });
  if (status !== 0) throw error ?? new Error("gzip failed.");
  const readme = readFileSync(`${root}README.md`, "utf8");
  const now = sized(readme, { module: input.length, gzipped: stdout.length, bindings: readFileSync(`${root}web/pkg/patworks_more.js`).length });
  if (now !== readme) writeFileSync(`${root}README.md`, now);
  console.log(SIZE_LINE.exec(now)[0]);
}
