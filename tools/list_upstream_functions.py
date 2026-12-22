#!/usr/bin/env python3
"""List every public function and class of PATworks into one JSON fixture.

    python3 -I tools/list_upstream_functions.py /path/to/patworks
    python3 -I tools/list_upstream_functions.py /path/to/patworks --check

The path is a git checkout of PATworks. The files are read from the commit
(HEAD, or --commit REV), not from the working folder, so the list always
belongs to the commit it names. Nothing is written there.

Public means what MATLAB lets a user call: every file <Name>.m under
+patworks and its namespace folders, except folders named +internal or
private. Its name here is the call without "patworks.": regression.PLS,
plot.spectra, setup. The first statement of the file says whether it is a
class or a function. A file without any statement is a help text
(Contents.m) and is listed apart, in "helpFiles". Scripts and files outside
+patworks (examples, tests, setup.m at the root) are not part of the
package's interface.

A function that says it is the "Old name of patworks.X, kept for
compatibility" is listed with "movedTo": "X"; it needs no row of its own in
docs/PORTING.md, only a note at the row of X.

Anything this script does not know how to read (a class folder @Name, a
.mlx, .mlapp or .p file, a file whose class or function has another name)
stops it, so that nothing public is missed in silence.

Writes tools/fixtures/upstream_functions.json, read by
tools/check_porting.mjs. --check writes nothing and fails when the committed
file differs.
"""
import argparse
import json
import pathlib
import re
import subprocess
import sys

OUT = pathlib.Path(__file__).resolve().parent / "fixtures" / "upstream_functions.json"
SOURCE = "https://github.com/JeppeHagedorn/patworks"


def git(root, *args):
    done = subprocess.run(["git", "-C", str(root), *args], capture_output=True)
    if done.returncode:
        sys.exit(f"git {' '.join(args)}: {done.stderr.decode().strip()}")
    return done.stdout


def blobs(root, entries):
    """The text of each (path, object id), read in one git process."""
    done = subprocess.run(["git", "-C", str(root), "cat-file", "--batch"], input="".join(f"{oid}\n" for _, oid in entries).encode(), capture_output=True, check=True)
    data, at = done.stdout, 0
    for path, oid in entries:
        end = data.index(b"\n", at)
        header = data[at:end].split()
        if header[:2] != [oid.encode(), b"blob"]:
            sys.exit(f"{path}: git has no such file content ({header})")
        size = int(header[2])
        yield path, data[end + 1 : end + 1 + size].decode("utf-8-sig")
        at = end + 1 + size + 1


def first_statement(text):
    """The first line that is not blank and not a comment (block comments too), with its continuation lines."""
    depth = 0
    lines = text.splitlines()
    for k, line in enumerate(lines):
        bare = line.strip()
        if bare == "%{":
            depth += 1
        elif bare == "%}" and depth:
            depth -= 1
        elif not depth and bare and not bare.startswith("%"):
            while "..." in bare and k + 1 < len(lines):
                k += 1
                bare = bare.split("...")[0] + " " + lines[k].strip()
            return bare
    return None


def describe(path, text):
    """{ name, kind, movedTo? } of one public file; None for a help text."""
    parts = path.split("/")
    stem = parts[-1][:-2]
    name = ".".join([part[1:] for part in parts[1:-1]] + [stem])
    statement = first_statement(text)
    if statement is None:
        return name, None
    declared = re.match(r"classdef\s*(?:\([^)]*\)\s*)?(\w+)", statement)
    kind = "class"
    if not declared:
        declared = re.match(r"function\s+(?:(?:\[[^\]]*\]|\w+)\s*=\s*)?(\w+)", statement)
        kind = "function"
    if not declared or declared.group(1) != stem:
        sys.exit(f"{path}: expected a class or function named {stem}, found: {statement[:100]}")
    entry = {"name": name, "kind": kind}
    moved = re.search(r"Old name of patworks\.([\w.]*\w)", text)
    if moved:
        entry["movedTo"] = moved.group(1)
    return name, entry


def listing(root, revision):
    commit = git(root, "rev-parse", f"{revision}^{{commit}}").decode().strip()
    entries = []
    for line in git(root, "ls-tree", "-r", "-z", commit, "--", "+patworks").decode().split("\0"):
        if not line:
            continue
        meta, path = line.split("\t")
        folders = path.split("/")[1:-1]
        if "+internal" in folders or "private" in folders:
            continue
        if any(folder.startswith("@") for folder in folders) or path.endswith((".mlx", ".mlapp", ".p")):
            sys.exit(f"{path}: this script does not read class folders, live scripts, apps or p-code; extend it")
        if not path.endswith(".m"):
            continue  # data files
        if any(not folder.startswith("+") for folder in folders):
            sys.exit(f"{path}: a .m file in a folder that is not a namespace; extend this script")
        entries.append((path, meta.split()[2]))
    functions, help_files = [], []
    for path, text in blobs(root, entries):
        name, entry = describe(path, text)
        if entry is None:
            help_files.append(name)
        else:
            functions.append(entry)
    if not functions:
        sys.exit(f"{root}: no +patworks package at {commit}")
    functions.sort(key=lambda f: (f["name"].count("."), f["name"].lower(), f["name"]))
    names = {f["name"] for f in functions}
    lost = [f"{f['name']} -> {f['movedTo']}" for f in functions if f.get("movedTo", f["name"]) not in names]
    if lost:
        sys.exit(f"old names that lead nowhere: {', '.join(lost)}")
    return {
        "source": SOURCE,
        "patworksCommit": commit,
        "note": "Public functions and classes of PATworks, written by tools/list_upstream_functions.py. Names are the MATLAB call without 'patworks.'; movedTo marks an old name kept for compatibility.",
        "counts": {
            "files": len(entries),
            "classes": sum(f["kind"] == "class" for f in functions),
            "functions": sum(f["kind"] == "function" for f in functions),
            "oldNames": sum("movedTo" in f for f in functions),
        },
        "helpFiles": help_files,
        "functions": functions,
    }


def written(found):
    """JSON with one function per line, so that a diff names what changed."""
    head = json.dumps({k: v for k, v in found.items() if k != "functions"}, indent=1)
    rows = ",\n".join("  " + json.dumps(f) for f in found["functions"])
    return head[:-2] + ',\n "functions": [\n' + rows + "\n ]\n}\n"


def main():
    parser = argparse.ArgumentParser(description="List PATworks' public functions and classes.")
    parser.add_argument("patworks", type=pathlib.Path, help="git checkout of PATworks")
    parser.add_argument("--commit", default="HEAD", help="revision to list (default HEAD)")
    parser.add_argument("--check", action="store_true", help="compare with the committed list instead of writing it")
    args = parser.parse_args()
    found = listing(args.patworks, args.commit)
    text = written(found)
    assert json.loads(text) == found
    c = found["counts"]
    summary = f"PATworks {found['patworksCommit'][:7]}: {c['classes']} classes and {c['functions']} functions in {c['files']} files ({c['oldNames']} old names, {len(found['helpFiles'])} help file)"
    if args.check:
        if not OUT.exists() or OUT.read_text() != text:
            sys.exit(f"{summary}\n{OUT.name} differs from this commit: run without --check, then look at what changed")
        print(f"{summary}: {OUT.name} is up to date")
        return
    OUT.write_text(text)
    print(f"{summary} -> {OUT}")


if __name__ == "__main__":
    main()
