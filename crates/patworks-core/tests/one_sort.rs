//! Sorting goes through `patworks_core::sort` only.
//!
//! Every standard-library sort called with its own closure adds a separate
//! monomorphised copy of driftsort or ipnsort (3–7 kB) to the WebAssembly
//! module. This test refuses, in the library sources of both crates (every
//! `.rs` file under `src/`, test items excepted), every way into the
//! standard library's sorts: the slice methods (`sort`, `sort_by`,
//! `sort_unstable_by_key`, `select_nth_unstable_by`, … as methods or
//! through a path such as `<[f64]>::sort_by`) and the collections that sort
//! (`BinaryHeap`, and `BTreeMap` / `BTreeSet`, whose `from_iter` sorts).
//! Use `sort::sort_f64`, `sort::sort_usize`, `sort::sort_indices_by` or
//! `sort::sort_by_f64_keys`, or add a helper to `src/sort.rs`.

use std::fs;
use std::path::{Path, PathBuf};

const SORTS: [&str; 10] = [
    "sort",
    "sort_by",
    "sort_by_key",
    "sort_by_cached_key",
    "sort_unstable",
    "sort_unstable_by",
    "sort_unstable_by_key",
    "select_nth_unstable",
    "select_nth_unstable_by",
    "select_nth_unstable_by_key",
];
const SORTING_TYPES: [&str; 3] = ["BinaryHeap", "BTreeMap", "BTreeSet"];

#[derive(Clone, Debug, PartialEq)]
enum Token {
    Ident(String),
    Punct(char),
}

/// Rust source as identifiers and punctuation, with comments, strings and
/// character literals removed; each token with its line.
fn tokens(text: &str) -> Vec<(Token, usize)> {
    let c: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut line = 1;
    let mut k = 0;
    // Advance to `end`, counting the lines passed.
    let skip = |k: &mut usize, line: &mut usize, end: usize| {
        let end = end.min(c.len());
        *line += c[*k..end].iter().filter(|ch| **ch == '\n').count();
        *k = end;
    };
    while k < c.len() {
        let ch = c[k];
        let next = c.get(k + 1).copied();
        if ch.is_whitespace() {
            let end = k + 1;
            skip(&mut k, &mut line, end);
        } else if ch == '/' && next == Some('/') {
            let end = (k..c.len()).find(|&j| c[j] == '\n').unwrap_or(c.len());
            skip(&mut k, &mut line, end);
        } else if ch == '/' && next == Some('*') {
            // Block comments nest in Rust.
            let (mut depth, mut j) = (0, k);
            while j < c.len() {
                if c[j] == '/' && c.get(j + 1) == Some(&'*') {
                    depth += 1;
                    j += 2;
                } else if c[j] == '*' && c.get(j + 1) == Some(&'/') {
                    depth -= 1;
                    j += 2;
                    if depth == 0 {
                        break;
                    }
                } else {
                    j += 1;
                }
            }
            skip(&mut k, &mut line, j);
        } else if (ch == 'r' || ch == 'b') && raw_string_at(&c, k).is_some() {
            let end = raw_string_at(&c, k).unwrap();
            skip(&mut k, &mut line, end);
        } else if ch == '"' {
            let mut j = k + 1;
            while j < c.len() && c[j] != '"' {
                j += if c[j] == '\\' { 2 } else { 1 };
            }
            skip(&mut k, &mut line, j + 1);
        } else if ch == '\'' {
            // A character literal ('x', '\n', '\u{..}') or a lifetime ('a).
            if next == Some('\\') {
                let end = (k + 2..c.len()).find(|&j| c[j] == '\'').unwrap_or(c.len());
                skip(&mut k, &mut line, end + 1);
            } else if c.get(k + 2) == Some(&'\'') {
                let end = k + 3;
                skip(&mut k, &mut line, end);
            } else {
                k += 1;
            }
        } else if ch.is_alphanumeric() || ch == '_' {
            let start = k;
            while k < c.len() && (c[k].is_alphanumeric() || c[k] == '_') {
                k += 1;
            }
            out.push((Token::Ident(c[start..k].iter().collect()), line));
        } else {
            out.push((Token::Punct(ch), line));
            k += 1;
        }
    }
    out
}

/// The end of a raw string (`r"…"`, `r#"…"#`, `br"…"`) starting at `k`.
fn raw_string_at(c: &[char], k: usize) -> Option<usize> {
    let mut j = k;
    if c.get(j) == Some(&'b') {
        j += 1;
    }
    if c.get(j) != Some(&'r') {
        return None;
    }
    // Not the tail of an identifier such as `for` or `bar`.
    if k > 0 && (c[k - 1].is_alphanumeric() || c[k - 1] == '_') {
        return None;
    }
    j += 1;
    let mut hashes = 0;
    while c.get(j) == Some(&'#') {
        hashes += 1;
        j += 1;
    }
    if c.get(j) != Some(&'"') {
        return None;
    }
    j += 1;
    while j < c.len() {
        if c[j] == '"' && (0..hashes).all(|h| c.get(j + 1 + h) == Some(&'#')) {
            return Some(j + 1 + hashes);
        }
        j += 1;
    }
    Some(c.len())
}

/// The tokens without the `#[cfg(test)]` items (a test module, a test-only
/// function or `use`): from the attribute to its `;` or through its braces.
fn without_test_items(t: Vec<(Token, usize)>) -> Vec<(Token, usize)> {
    let is = |k: usize, s: &str| matches!(t.get(k), Some((Token::Ident(x), _)) if x == s);
    let p = |k: usize, ch: char| matches!(t.get(k), Some((Token::Punct(x), _)) if *x == ch);
    let mut out = Vec::new();
    let mut k = 0;
    while k < t.len() {
        let test_attribute = p(k, '#')
            && p(k + 1, '[')
            && is(k + 2, "cfg")
            && p(k + 3, '(')
            && is(k + 4, "test")
            && p(k + 5, ')')
            && p(k + 6, ']');
        if !test_attribute {
            out.push(t[k].clone());
            k += 1;
            continue;
        }
        let mut j = k + 7;
        while j < t.len() && !p(j, '{') && !p(j, ';') {
            j += 1;
        }
        if p(j, '{') {
            let mut depth = 0;
            while j < t.len() {
                if p(j, '{') {
                    depth += 1;
                } else if p(j, '}') {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                j += 1;
            }
        }
        k = j + 1;
    }
    out
}

/// Lines (1-based) of `text` that reach a standard-library sort.
fn std_sorts(text: &str) -> Vec<usize> {
    let t = without_test_items(tokens(text));
    let p = |k: usize, ch: char| matches!(t.get(k), Some((Token::Punct(x), _)) if *x == ch);
    let mut lines = Vec::new();
    for (k, (token, line)) in t.iter().enumerate() {
        let Token::Ident(name) = token else { continue };
        let reached = if SORTING_TYPES.contains(&name.as_str()) {
            true
        } else if SORTS.contains(&name.as_str()) {
            // `.sort(…)` (spaces and line breaks allowed), or a path such as
            // `<[T]>::sort_by` called or used as a value; not the module
            // path `crate::sort::…` nor `use crate::sort;`.
            let method = k > 0 && p(k - 1, '.');
            let path = k > 1
                && p(k - 1, ':')
                && p(k - 2, ':')
                && (p(k + 1, '(') || p(k + 1, ')') || p(k + 1, ',') || p(k + 1, ';'))
                && !matches!(t.get(k - 3), Some((Token::Ident(x), _)) if x == "crate" || x == "self" || x == "super");
            method || path
        } else {
            false
        };
        if reached {
            lines.push(*line);
        }
    }
    lines.dedup();
    lines
}

fn sources(dir: &Path, out: &mut Vec<PathBuf>) {
    let mut entries: Vec<PathBuf> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    entries.sort();
    for path in entries {
        if path.is_dir() {
            sources(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

#[test]
fn std_sorts_only_in_sort_rs() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let mut found = Vec::new();
    for dir in ["patworks-core/src", "patworks-wasm/src"] {
        let mut files = Vec::new();
        sources(&root.join(dir), &mut files);
        assert!(!files.is_empty(), "no sources in {dir}");
        for path in files {
            if path.ends_with("patworks-core/src/sort.rs") {
                continue;
            }
            let text = fs::read_to_string(&path).unwrap();
            for line in std_sorts(&text) {
                let shown = text.lines().nth(line - 1).unwrap_or("").trim();
                found.push(format!("{}:{line}: {shown}", path.display()));
            }
        }
    }
    assert!(
        found.is_empty(),
        "standard-library sorts outside src/sort.rs (use patworks_core::sort):\n{}",
        found.join("\n")
    );
}

#[test]
fn every_way_in_is_caught() {
    let caught = [
        "fn f(v: &mut [f64]) { v.sort_by(f64::total_cmp); }",
        "fn f(v: &mut [f64]) { <[f64]>::sort_by(v, f64::total_cmp); }",
        "fn f(v: &mut Vec<u8>) { let s = \"http://example\"; v.sort_unstable(); }",
        "fn f(v: &mut Vec<u8>) { v.sort_unstable_by_key (|x| *x); }",
        "fn f(v: &mut Vec<u8>) { v\n    .sort(); }",
        "#[cfg(test)] fn helper() {}\nfn f(v: &mut [f64]) { v.sort_by(|a, b| b.total_cmp(a)); }",
        "fn f(v: &mut [u8]) { v.select_nth_unstable_by(1, |a, b| a.cmp(b)); }",
        "fn f(v: Vec<u8>) -> usize { v.into_iter().collect::<std::collections::BTreeSet<_>>().len() }",
        "use std::collections::BinaryHeap;",
        "fn f(v: &mut [u8]) { let g = <[u8]>::sort_unstable; g(v); }",
        "fn f(v: &mut [u8]) { v.sort(); /* } */ }",
        "fn f(v: &mut [u8]) { let c = '\"'; v.sort(); }",
        "fn f(v: &mut [u8]) { let s = r#\"\"\"#; v.sort(); }",
        "fn f(v: &mut [u8]) { for x in v.iter() { let _ = x; } v.sort(); }",
    ];
    for source in caught {
        assert!(!std_sorts(source).is_empty(), "not caught: {source}");
    }
    let allowed = [
        "use crate::sort;",
        "use crate::sort::{sort_f64, sort_usize};",
        "fn f(v: &mut [f64]) { crate::sort::sort_f64(v); sort::sort_usize(&mut []); }",
        "fn f() { let s = \"v.sort()\"; } // v.sort_by(f64::total_cmp)",
        "/* v.sort() */ fn sorted_order() {}",
        "#[cfg(test)]\nmod tests { fn f(v: &mut [u8]) { v.sort(); } }",
        "#[cfg(test)]\nuse std::collections::BTreeMap;",
        "fn f(v: &mut [u8]) -> bool { v.is_sorted() }",
    ];
    for source in allowed {
        assert!(std_sorts(source).is_empty(), "wrongly caught: {source}");
    }
}
