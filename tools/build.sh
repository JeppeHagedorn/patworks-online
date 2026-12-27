#!/usr/bin/env bash
# Build the WebAssembly modules and their JS bindings into web/pkg, and write
# the size of the third one into README.md: commit both.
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
# The `wasm` profile (Cargo.toml) is `release` optimised for size. Three
# modules from one source (crates/patworks-wasm/src/lib.rs): the start
# module, which the page loads first; the extras module, which patworks.js
# loads on first use; and the module of the families made from wave 12 on,
# which it loads with the first call of one of them. Each is built with one
# feature and gets the name after the colon.
OUT="${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/wasm"
for module in start:patworks_wasm extra:patworks_extra more:patworks_more; do
    name="${module#*:}"
    cargo build -p patworks-wasm --profile wasm --target wasm32-unknown-unknown \
        --no-default-features --features "${module%%:*}"
    [ "$name" = patworks_wasm ] || cp "$OUT/patworks_wasm.wasm" "$OUT/$name.wasm"
    wasm-bindgen --target web --no-typescript --out-dir web/pkg "$OUT/$name.wasm"
done
# The SHA-256 of each file of web/pkg: the service worker stores an offline
# copy only when every file matches (all modules from one build).
node --input-type=module -e '
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const names = ["patworks_extra", "patworks_more", "patworks_wasm"].flatMap((n) => [`${n}.js`, `${n}_bg.wasm`]);
const files = Object.fromEntries(names.map((n) => [n, createHash("sha256").update(readFileSync("web/pkg/" + n)).digest("hex")]));
writeFileSync("web/pkg/build.json", JSON.stringify({ files }, null, 1) + "\n");
'
# This build.json names the engine's files only: a mark left by
# tools/stamp_build.mjs would make the service worker refuse it.
sed 's/^const STAMPED = true;$/const STAMPED = false;/' web/sw.js > web/sw.js.new && cat web/sw.js.new > web/sw.js && rm web/sw.js.new
# The size of the third module in README.md, which grows with every family.
node tools/module_size.mjs
ls -l web/pkg
