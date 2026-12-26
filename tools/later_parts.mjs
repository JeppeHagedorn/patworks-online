// The files of web/ that load with the first call of a function that needs
// them (scans.js, studies.js, families.js, envelope.js and so on: what
// patworks.js gives to laterPart() or familyPart()): what patworks.js starts
// with, and patworks.js where such a file is missing. Used by the checks of
// those functions.

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const web = fileURLToPath(new URL("../web/", import.meta.url));

/** The files of web/ that patworks.js loads at its start: what it imports, and what that imports. */
export function atStart() {
  const files = new Set();
  const follow = (file) => {
    if (files.has(file)) return;
    files.add(file);
    for (const [, next] of readFileSync(`${web}${file}`, "utf8").matchAll(/^(?:import|export)\b[^;]*?from\s*"\.\/([^"]+)"/gm)) follow(next);
  };
  follow("patworks.js");
  return files;
}

/** The files whose functions patworks.js hands on (its laterPart() and familyPart()): their source is that of the API too. */
export const laterParts = [...readFileSync(`${web}patworks.js`, "utf8").matchAll(/^const \w+ = (?:laterPart|familyPart)\(.*?import\("\.\/([^"]+)"\)/gm)].map(([, file]) => file);

/** What `use` gives for a patworks.js that finds no file called `missing`, with its engine loaded. */
export async function without(missing, use) {
  const folder = mkdtempSync(`${tmpdir()}/patworks-`);
  try {
    cpSync(web, folder, { recursive: true, filter: (path) => !path.endsWith(`/${missing}`) });
    writeFileSync(`${folder}/package.json`, `{ "type": "module" }`);
    const pw = await import(pathToFileURL(`${folder}/patworks.js`));
    await pw.load({ module: readFileSync(`${web}pkg/patworks_wasm_bg.wasm`), extra: readFileSync(`${web}pkg/patworks_extra_bg.wasm`), more: readFileSync(`${web}pkg/patworks_more_bg.wasm`) });
    return await use(pw);
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/**
 * A copy of web/ whose patworks.js also exports `handed()`, what it hands to
 * the part called `part`: { pw, folder, handed }, with its engine loaded. For a
 * function of a part file that is not in the API yet. The copy goes with the process.
 */
export async function opened(part) {
  const folder = mkdtempSync(`${tmpdir()}/patworks-`);
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
  cpSync(web, folder, { recursive: true });
  writeFileSync(`${folder}/package.json`, `{ "type": "module" }`);
  const source = readFileSync(`${folder}/patworks.js`, "utf8");
  const [, needs] = new RegExp(`^const ${part} = laterPart\\(.*?, (\\(\\) => \\(\\{.*\\}\\))\\);$`, "m").exec(source);
  writeFileSync(`${folder}/patworks.js`, `${source}\nexport const handed = ${needs};\n`);
  const pw = await import(pathToFileURL(`${folder}/patworks.js`));
  await pw.load({ module: readFileSync(`${web}pkg/patworks_wasm_bg.wasm`), extra: readFileSync(`${web}pkg/patworks_extra_bg.wasm`), prefetch: false });
  return { pw, folder, handed: pw.handed };
}

/** How a promise ends, in words: "done", or the code and message of its refusal. */
export const saidBy = (promise) => promise.then(() => "done", (error) => `${error.code}: ${error.message}`);
