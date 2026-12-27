#!/usr/bin/env node
// After a merge of two branches that each added methods: write the files anew
// that tools write whole, so that no one has to merge them.
//
//   git merge <branch>                     (settle what a person wrote; git add)
//   node tools/after_merge.mjs             then this; look at git diff; commit
//   node tools/after_merge.mjs --no-build  without the engine, where neither branch changed Rust
//
// Git keeps this branch's version of those files, without conflict marks in it
// (.gitattributes), and calls them unmerged. In order:
//   docs/PORTING.md           its two lines that count, and the table of what a
//                             route refuses: conflict marks around those alone
//                             are taken out (any other is yours to settle)
//   README.md                 the same for the line with the size of the third
//                             module, which build.sh writes
//   new_protocol.mjs          the list of offline files, as web/sw.js now has it
//   build.sh                  web/pkg, and that size
//   check_porting.mjs --write   the counts
//   check_contract.mjs --write  the golden table and the reasons (two minutes:
//                             it prints every cell that changed; look at them)
//   build_library.mjs         the Library's two files
// It stops at the first that fails; start it again once that is right.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SIZE_LINE } from "./module_size.mjs";

export const WRITTEN = ["web/pkg/", "web/library-list.json", "web/library-data.json", "tools/fixtures/contract_golden.json", "tools/fixtures/sw_protocols.json"];
const MARK = /^(<{7}|\|{7}|>{7}) /m;
const COUNTS = /^(Summary: \d+ |The \d+ rows name \d+ of the )/;

/** docs/PORTING.md or README.md without the conflict marks around what the tools write: this branch's lines are kept, the tools write them anew. */
export function settled(text) {
  const out = [];
  let inTable = false;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith("<!-- refusals: written by")) inTable = true;
    if (lines[i].startsWith("<!-- end of refusals")) inTable = false;
    const end = lines[i].startsWith("<<<<<<< ") ? lines.findIndex((line, k) => k > i && line.startsWith(">>>>>>> ")) : -1;
    if (end < 0) {
      out.push(lines[i]);
      continue;
    }
    const block = lines.slice(i + 1, end);
    const middle = block.findIndex((line) => line === "=======");
    const base = block.findIndex((line) => line.startsWith("||||||| "));
    const ours = block.slice(0, base < 0 ? middle : base);
    const ofTools = inTable || block.every((line, k) => k === middle || k === base || line === "" || COUNTS.test(line) || SIZE_LINE.test(line));
    out.push(...(ofTools ? ours : lines.slice(i, end + 1)));
    i = end;
  }
  return out.join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const unknown = process.argv.slice(2).filter((arg) => arg !== "--no-build");
  const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  const stop = (message) => {
    console.error(message);
    process.exit(1);
  };
  if (unknown.length) stop(`There is no option ${unknown.join(" ")}: only --no-build.`);
  for (const path of ["docs/PORTING.md", "README.md"]) {
    const before = readFileSync(root + path, "utf8");
    if (settled(before) !== before) writeFileSync(root + path, settled(before));
  }
  const open = git("diff", "--name-only", "--diff-filter=U").filter((path) => !WRITTEN.some((own) => path.startsWith(own)) && MARK.test(readFileSync(root + path, "utf8")));
  if (open.length) stop(`These files still have conflict marks, and what stands between them was written by people: settle them first.\n  ${open.join("\n  ")}`);
  const steps = [
    ["node", "tools/new_protocol.mjs"],
    ...(process.argv.includes("--no-build") ? [] : [["bash", "tools/build.sh"]]),
    ["node", "tools/check_porting.mjs", "--write"],
    ["node", "tools/check_contract.mjs", "--write"],
    ["node", "tools/build_library.mjs"],
  ];
  for (const [command, ...args] of steps) {
    console.log(`\n== ${args.join(" ")}`);
    if (spawnSync(command, args, { cwd: root, stdio: "inherit" }).status !== 0) stop(`\n${args.join(" ")} failed: put that right and start again.`);
  }
  console.log(`\nWritten. git add ${[...WRITTEN, "docs/PORTING.md", "README.md", "web/sw.js", "web/app.js", "web/monitor.js"].join(" ")}\nThen the checks of both families, tools/check_families.mjs and tools/check_library.mjs.`);
}
