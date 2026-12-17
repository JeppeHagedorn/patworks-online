#!/usr/bin/env bash
# Build the WebAssembly module and its JS bindings into web/pkg.
#
# Needs the wasm32 target and a wasm-bindgen CLI of the same version as the
# wasm-bindgen crate pinned in crates/patworks-wasm/Cargo.toml:
#   rustup target add wasm32-unknown-unknown
#   cargo install wasm-bindgen-cli --version 0.2.100 --locked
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
OUT=target/wasm32-unknown-unknown/wasm
cargo build -p patworks-wasm --profile wasm --target wasm32-unknown-unknown \
    --no-default-features --features start
wasm-bindgen --target web --no-typescript --out-dir web/pkg "$OUT/patworks_wasm.wasm"
cargo build -p patworks-wasm --profile wasm --target wasm32-unknown-unknown \
    --no-default-features --features extra
cp "$OUT/patworks_wasm.wasm" "$OUT/patworks_extra.wasm"
wasm-bindgen --target web --no-typescript --out-dir web/pkg "$OUT/patworks_extra.wasm"
ls -l web/pkg
