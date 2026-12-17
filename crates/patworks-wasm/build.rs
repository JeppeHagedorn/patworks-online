//! `PATWORKS_SOURCE_ID`: a hash of the sources both WebAssembly modules are
//! built from (tools/build.sh builds this crate twice, with the `start` and
//! the `extra` feature; see source_id.rs). The page checks that the two
//! modules it loads carry the same id, so that a start module and an extras
//! module from different builds are never used together.

#[path = "source_id.rs"]
mod source_id;

use std::path::PathBuf;

fn main() {
    let root = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("../..");
    let root = root.canonicalize().unwrap();
    for file in source_id::source_files(&root) {
        println!("cargo:rerun-if-changed={}", root.join(file).display());
    }
    // A module file added later is found through a changed declaration.
    println!("cargo:rerun-if-changed=source_id.rs");
    println!(
        "cargo:rustc-env=PATWORKS_SOURCE_ID={}",
        source_id::source_id(&root)
    );
}
