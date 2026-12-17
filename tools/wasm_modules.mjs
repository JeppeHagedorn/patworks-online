// The engine's two WebAssembly modules in web/pkg (tools/build.sh), loaded
// from their files and initialised, for scripts that call the bindings
// directly: `start` (patworks_wasm, what the page loads first) and `extra`
// (patworks_extra, what patworks.js loads on first use). `engine` looks a
// name up in the start module, then in the extras module. Initialising here
// and in pw.load() is harmless: each module is instantiated once.

import { readFileSync } from "node:fs";
import * as start from "../web/pkg/patworks_wasm.js";
import * as extra from "../web/pkg/patworks_extra.js";

const pkg = new URL("../web/pkg/", import.meta.url);
export const bytes = {
  start: readFileSync(new URL("patworks_wasm_bg.wasm", pkg)),
  extra: readFileSync(new URL("patworks_extra_bg.wasm", pkg)),
};
start.initSync({ module: bytes.start });
extra.initSync({ module: bytes.extra });

export { start, extra };
export const engine = new Proxy({}, { get: (_, name) => (name in start ? start[name] : extra[name]) });

/** Bytes of WebAssembly memory in use by both modules. */
export function memoryBytes() {
  return start.initSync({ module: bytes.start }).memory.buffer.byteLength + extra.initSync({ module: bytes.extra }).memory.buffer.byteLength;
}
