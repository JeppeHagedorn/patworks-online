#!/usr/bin/env bash
# Build the WebAssembly module and its JS bindings into web/pkg.
#
# Needs the wasm32 target and a wasm-bindgen CLI of the same version as the
# wasm-bindgen crate pinned in crates/patworks-wasm/Cargo.toml:
#   rustup target add wasm32-unknown-unknown
#   cargo install wasm-bindgen-cli --version 0.2.100 --locked
# and Node (for web/pkg/build.json).
set -euo pipefail
cd "$(dirname "$0")/.."

# Panic-location strings in the module carry source paths. Map this machine's
# paths to fixed ones so that the same source and toolchain give the same bytes
# anywhere (CI compares its build with the committed web/pkg).
CARGO_HOME_DIR="${CARGO_HOME:-$HOME/.cargo}"
export RUSTFLAGS="--remap-path-prefix=$CARGO_HOME_DIR=/cargo --remap-path-prefix=$PWD=/src"
# The `wasm` profile (Cargo.toml) is `release` optimised for size. Two
# modules from one source (crates/patworks-wasm/src/lib.rs): the start
# module, which the page loads first, and the extras module, which
# patworks.js loads on first use.
OUT="${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/wasm"
cargo build -p patworks-wasm --profile wasm --target wasm32-unknown-unknown \
    --no-default-features --features start
wasm-bindgen --target web --no-typescript --out-dir web/pkg "$OUT/patworks_wasm.wasm"
cargo build -p patworks-wasm --profile wasm --target wasm32-unknown-unknown \
    --no-default-features --features extra
cp "$OUT/patworks_wasm.wasm" "$OUT/patworks_extra.wasm"
wasm-bindgen --target web --no-typescript --out-dir web/pkg "$OUT/patworks_extra.wasm"
# The SHA-256 of each file of web/pkg: the service worker stores an offline
# copy only when every file matches (both modules from one build).
node --input-type=module -e '
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const names = ["patworks_extra.js", "patworks_extra_bg.wasm", "patworks_wasm.js", "patworks_wasm_bg.wasm"];
const files = Object.fromEntries(names.map((n) => [n, createHash("sha256").update(readFileSync("web/pkg/" + n)).digest("hex")]));
writeFileSync("web/pkg/build.json", JSON.stringify({ files }, null, 1) + "\n");
'
# This build.json names the engine's files only: a mark left by
# tools/stamp_build.mjs would make the service worker refuse it.
sed 's/^const STAMPED = true;$/const STAMPED = false;/' web/sw.js > web/sw.js.new && cat web/sw.js.new > web/sw.js && rm web/sw.js.new
ls -l web/pkg
