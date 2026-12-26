// The engine's three WebAssembly modules in web/pkg (tools/build.sh), loaded
// from their files and initialised, for scripts that call the bindings
// directly: `start` (patworks_wasm, what the page loads first), `extra`
// (patworks_extra, what patworks.js loads on first use) and `more`
// (patworks_more, the families of docs/ADDING_A_FAMILY.md, likewise).
// `engine` looks a name up in them, in that order. Initialising here
// and in pw.load() is harmless: each module is instantiated once.

import { readFileSync } from "node:fs";
import * as start from "../web/pkg/patworks_wasm.js";
import * as extra from "../web/pkg/patworks_extra.js";
import * as more from "../web/pkg/patworks_more.js";

const pkg = new URL("../web/pkg/", import.meta.url);
export const bytes = {
  start: readFileSync(new URL("patworks_wasm_bg.wasm", pkg)),
  extra: readFileSync(new URL("patworks_extra_bg.wasm", pkg)),
  more: readFileSync(new URL("patworks_more_bg.wasm", pkg)),
};
start.initSync({ module: bytes.start });
extra.initSync({ module: bytes.extra });
more.initSync({ module: bytes.more });

export { start, extra, more };
export const engine = new Proxy({}, { get: (_, name) => (name in start ? start : name in extra ? extra : more)[name] });

/** Bytes of WebAssembly memory in use by the modules. */
export function memoryBytes() {
  return [[start, bytes.start], [extra, bytes.extra], [more, bytes.more]].reduce((sum, [glue, module]) => sum + glue.initSync({ module }).memory.buffer.byteLength, 0);
}
