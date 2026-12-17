// The source id of the WebAssembly modules (included by build.rs and by
// tests/source_id.rs): FNV-1a 64 over the files the modules are compiled
// from, found by following `mod name;` declarations from each crate's
// lib.rs, plus the manifests and the lockfile, sorted by path relative to
// the workspace, with CRLF line endings read as LF. So the id is the same on
// any checkout of the same commit (CRLF or not, untracked files or not), and
// changes when a compiled file changes.

use std::fs;
use std::path::{Path, PathBuf};

/// The files of a crate: `lib` and every module file it declares, recursively.
fn module_files(file: &Path, out: &mut Vec<PathBuf>) {
    out.push(file.to_path_buf());
    let text = fs::read_to_string(file).unwrap_or_else(|e| panic!("{}: {e}", file.display()));
    let stem = file.file_stem().unwrap().to_string_lossy().into_owned();
    let parent = file.parent().unwrap();
    // `lib.rs` and `mod.rs` declare modules beside them; `name.rs` in `name/`.
    let dir = if stem == "lib" || stem == "mod" || stem == "main" {
        parent.to_path_buf()
    } else {
        parent.join(&stem)
    };
    for line in text.lines() {
        let mut rest = line.trim();
        for prefix in ["pub(crate) ", "pub(super) ", "pub "] {
            if let Some(r) = rest.strip_prefix(prefix) {
                rest = r;
            }
        }
        let Some(name) = rest.strip_prefix("mod ").and_then(|r| r.strip_suffix(';')) else {
            continue;
        };
        let name = name.trim();
        let flat = dir.join(format!("{name}.rs"));
        let nested = dir.join(name).join("mod.rs");
        let path = if flat.exists() { flat } else { nested };
        module_files(&path, out);
    }
}

/// The files the id covers, relative to `root` (the workspace), sorted.
pub fn source_files(root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for lib in [
        "crates/patworks-core/src/lib.rs",
        "crates/patworks-wasm/src/lib.rs",
    ] {
        module_files(&root.join(lib), &mut files);
    }
    for file in [
        "Cargo.toml",
        "Cargo.lock",
        "crates/patworks-core/Cargo.toml",
        "crates/patworks-wasm/Cargo.toml",
    ] {
        files.push(root.join(file));
    }
    let mut relative: Vec<PathBuf> = files
        .iter()
        .map(|f| f.strip_prefix(root).unwrap().to_path_buf())
        .collect();
    relative.sort();
    relative.dedup();
    relative
}

/// The id: 16 hex digits.
pub fn source_id(root: &Path) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut feed = |bytes: &[u8]| {
        for b in bytes {
            hash ^= u64::from(*b);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
    };
    for path in source_files(root) {
        let name = path.to_string_lossy().replace('\\', "/");
        feed(name.as_bytes());
        feed(&[0]);
        let bytes = fs::read(root.join(&path)).unwrap();
        let mut text = Vec::with_capacity(bytes.len());
        let mut k = 0;
        while k < bytes.len() {
            if bytes[k] == b'\r' && bytes.get(k + 1) == Some(&b'\n') {
                k += 1;
                continue;
            }
            text.push(bytes[k]);
            k += 1;
        }
        feed(&text);
        feed(&[0]);
    }
    format!("{hash:016x}")
}
