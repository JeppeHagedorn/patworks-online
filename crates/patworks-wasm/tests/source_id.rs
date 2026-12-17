//! The source id (source_id.rs, used by build.rs) depends on what is
//! compiled, not on how the checkout stores it.

#[path = "../source_id.rs"]
mod source_id;

use std::fs;
use std::path::{Path, PathBuf};

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap();
        if name == "target" || name == ".git" {
            continue;
        }
        if path.is_dir() {
            copy(&path, &to.join(name));
        } else {
            fs::copy(&path, to.join(name)).unwrap();
        }
    }
}

fn workspace_copy(tag: &str) -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let to = std::env::temp_dir().join(format!("patworks-source-id-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&to);
    for item in ["Cargo.toml", "Cargo.lock"] {
        fs::create_dir_all(&to).unwrap();
        fs::copy(root.join(item), to.join(item)).unwrap();
    }
    for krate in ["patworks-core", "patworks-wasm"] {
        let from = root.join("crates").join(krate);
        fs::create_dir_all(to.join("crates").join(krate)).unwrap();
        fs::copy(
            from.join("Cargo.toml"),
            to.join("crates").join(krate).join("Cargo.toml"),
        )
        .unwrap();
        copy(
            &from.join("src"),
            &to.join("crates").join(krate).join("src"),
        );
    }
    to
}

#[test]
fn line_endings_and_untracked_files_do_not_change_the_id() {
    let root = workspace_copy("crlf");
    let before = source_id::source_id(&root);
    let files = source_id::source_files(&root);
    assert!(files
        .iter()
        .any(|f| f.ends_with("crates/patworks-core/src/pcr.rs")));
    assert!(files
        .iter()
        .any(|f| f.ends_with("crates/patworks-wasm/src/state.rs")));
    // Every file with CRLF line endings, as a Windows checkout may write them.
    for file in &files {
        let text = fs::read_to_string(root.join(file)).unwrap();
        fs::write(root.join(file), text.replace('\n', "\r\n")).unwrap();
    }
    // A stray file that no module declares.
    fs::write(
        root.join("crates/patworks-core/src/notes.rs"),
        "// scratch\n",
    )
    .unwrap();
    assert_eq!(source_id::source_id(&root), before);
    // A change to a compiled file does change it.
    let pcr = root.join("crates/patworks-core/src/pcr.rs");
    let text = fs::read_to_string(&pcr).unwrap();
    fs::write(&pcr, format!("{text}// changed\n")).unwrap();
    assert_ne!(source_id::source_id(&root), before);
    fs::remove_dir_all(&root).unwrap();
}
