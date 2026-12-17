//! Sorting goes through `patworks_core::sort` only.
//!
//! Every standard-library sort called with its own closure adds a separate
//! monomorphised copy of driftsort or ipnsort (3–7 kB) to the WebAssembly
//! module. This test refuses such calls in the library sources of both
//! crates (test modules excepted); use `sort::sort_f64`, `sort::sort_usize`
//! or `sort::sort_indices_by`, or add a helper to `src/sort.rs`.

use std::fs;
use std::path::Path;

const SORTS: [&str; 9] = [
    ".sort(",
    ".sort_unstable(",
    ".sort_by(",
    ".sort_unstable_by(",
    ".sort_by_key(",
    ".sort_unstable_by_key(",
    ".sort_by_cached_key(",
    ".select_nth_unstable",
    "BinaryHeap",
];

#[test]
fn std_sorts_only_in_sort_rs() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let mut found = Vec::new();
    for dir in ["patworks-core/src", "patworks-wasm/src"] {
        let mut files: Vec<_> = fs::read_dir(root.join(dir))
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| p.extension().is_some_and(|e| e == "rs"))
            .collect();
        files.sort();
        assert!(!files.is_empty(), "no sources in {dir}");
        for path in files {
            if path.file_name().unwrap() == "sort.rs" {
                continue;
            }
            let text = fs::read_to_string(&path).unwrap();
            // Library code only: stop at the test module.
            let library = text.split("#[cfg(test)]").next().unwrap();
            for (k, line) in library.lines().enumerate() {
                let code = line.split("//").next().unwrap();
                if SORTS.iter().any(|s| code.contains(s)) {
                    found.push(format!("{}:{}: {}", path.display(), k + 1, line.trim()));
                }
            }
        }
    }
    assert!(
        found.is_empty(),
        "standard-library sorts outside src/sort.rs (use patworks_core::sort):\n{}",
        found.join("\n")
    );
}
