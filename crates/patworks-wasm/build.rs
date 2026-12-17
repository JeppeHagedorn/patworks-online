//! `PATWORKS_SOURCE_ID`: a hash of the sources both WebAssembly modules are
//! built from (tools/build.sh builds this crate twice, with the `start` and
//! the `extra` feature). The page checks that the two modules it loads carry
//! the same id, so that a start module and an extras module from different
//! builds are never used together.

use std::fs;
use std::path::{Path, PathBuf};

fn collect(dir: &Path, out: &mut Vec<PathBuf>) {
    let mut entries: Vec<PathBuf> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    entries.sort();
    for path in entries {
        if path.is_dir() {
            collect(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

fn main() {
    let crate_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let root = crate_dir.join("../..");
    let mut files = Vec::new();
    for dir in ["crates/patworks-core/src", "crates/patworks-wasm/src"] {
        println!("cargo:rerun-if-changed={}", root.join(dir).display());
        collect(&root.join(dir), &mut files);
    }
    for file in [
        "Cargo.toml",
        "Cargo.lock",
        "crates/patworks-core/Cargo.toml",
        "crates/patworks-wasm/Cargo.toml",
    ] {
        println!("cargo:rerun-if-changed={}", root.join(file).display());
        files.push(root.join(file));
    }
    // FNV-1a, 64 bits, over each file's path (relative to the workspace)
    // and contents.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut feed = |bytes: &[u8]| {
        for b in bytes {
            hash ^= u64::from(*b);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
    };
    for path in &files {
        let relative = path
            .strip_prefix(&root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        feed(relative.as_bytes());
        feed(&[0]);
        feed(&fs::read(path).unwrap());
        feed(&[0]);
    }
    println!("cargo:rustc-env=PATWORKS_SOURCE_ID={hash:016x}");
}
