#!/usr/bin/env python3
"""The defaults PATworks' own source gives its options, as one JSON fixture.

    python3 -I tools/extract_library_defaults.py /path/to/patworks
    python3 -I tools/extract_library_defaults.py /path/to/patworks --check

The path is a git checkout of PATworks; the files are read from the commit in
COMMIT (or --commit REV), not from the working folder, and nothing is written
there. For every public function and class with options (the names are those
of tools/fixtures/upstream_functions.json) it reads the `arguments` block: of
the function itself, or of the constructor of a class. An option is a line
"options.Name ... = value", or "opts.Name ... = value"; the value is kept as
MATLAB writes it, without a comment. Not MATLAB: nothing is run or computed.

Writes tools/fixtures/library_defaults.json, which tools/check_library.mjs
compares with the defaults of the Library. --check writes nothing and fails
when the committed file differs.
"""
import argparse
import json
import pathlib
import re
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE / "fixtures" / "library_defaults.json"
COMMIT = "004e1f4"
NAMES = HERE / "fixtures" / "upstream_functions.json"


def git(root, *args):
    done = subprocess.run(["git", "-C", str(root), *args], capture_output=True)
    if done.returncode:
        sys.exit(f"git {' '.join(args)}: {done.stderr.decode().strip()}")
    return done.stdout.decode("utf-8-sig")


def statements(text):
    """The statements of a file, one line each: no comments, continuation lines joined."""
    joined = ""
    depth = 0
    for line in text.splitlines():
        bare = line.strip()
        if bare in ("%{", "%}"):
            depth += 1 if bare == "%{" else -1
            continue
        if depth or not bare or bare.startswith("%"):
            continue
        code = uncommented(bare)
        if code.rstrip().endswith("..."):
            joined += code.rstrip()[:-3] + " "
            continue
        yield (joined + code).strip()
        joined = ""


def uncommented(line):
    """A line up to its comment; % inside a string is none, nor is ' after a name (a transpose)."""
    quote = None
    for k, c in enumerate(line):
        if quote:
            if c == quote:
                quote = None
        elif c == '"' or (c == "'" and (k == 0 or not (line[k - 1].isalnum() or line[k - 1] in ")]}'."))):
            quote = c
        elif c == "%":
            return line[:k]
        elif line.startswith("...", k):
            return line[: k + 3]
    return line


def default_of(line):
    """(Name, value) of an option's line; value None for one without a default."""
    declared = re.match(r"(?:options|opts)\.(\w+)(.*)$", line, re.S)
    if not declared:
        return None
    name, rest = declared.groups()
    depth, quote = 0, None
    for k, c in enumerate(rest):
        if quote:
            quote = None if c == quote else quote
        elif c in "\"'":
            quote = c
        elif c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
        elif c == "=" and not depth:
            return name, rest[k + 1 :].strip().rstrip(";").strip()
    return name, None


def options_of(text, stem):
    """{ Name: value } of the arguments block of the function `stem` (of a class: its constructor)."""
    found, inside, block = {}, False, False
    for line in statements(text):
        if re.match(r"function\b", line):
            if inside:
                break
            inside = re.search(rf"\b{stem}\s*(\(|$)", line) is not None
            block = False
        elif inside and re.match(r"arguments\b", line):
            block = "Output" not in line
        elif block and line == "end":
            block = False
        elif block:
            option = default_of(line)
            if option:
                found[option[0]] = option[1]
    return found


def main():
    parser = argparse.ArgumentParser(description="The defaults of PATworks' options.")
    parser.add_argument("patworks", type=pathlib.Path, help="git checkout of PATworks")
    parser.add_argument("--commit", default=COMMIT, help=f"revision to read (default {COMMIT})")
    parser.add_argument("--check", action="store_true", help="compare with the committed file instead of writing it")
    args = parser.parse_args()
    commit = git(args.patworks, "rev-parse", f"{args.commit}^{{commit}}").strip()
    functions = {}
    for function in json.loads(NAMES.read_text())["functions"]:
        *folders, stem = function["name"].split(".")
        path = "/".join(["+patworks", *(f"+{folder}" for folder in folders), f"{stem}.m"])
        options = options_of(git(args.patworks, "show", f"{commit}:{path}"), stem)
        if options:
            functions[function["name"]] = options
    head = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Defaults in the arguments blocks of PATworks' public functions and constructors, as MATLAB writes them (null: the option has none), written by tools/extract_library_defaults.py.",
    }
    rows = ",\n".join(f"  {json.dumps(name)}: {json.dumps(options)}" for name, options in sorted(functions.items()))
    text = json.dumps(head, indent=1)[:-2] + ',\n "functions": {\n' + rows + "\n }\n}\n"
    summary = f"PATworks {commit[:7]}: {sum(map(len, functions.values()))} options of {len(functions)} functions and classes"
    if args.check:
        if not OUT.exists() or OUT.read_text() != text:
            sys.exit(f"{summary}\n{OUT.name} differs from this commit: run without --check, then look at what changed")
        print(f"{summary}: {OUT.name} is up to date")
        return
    OUT.write_text(text)
    print(f"{summary} -> {OUT}")


if __name__ == "__main__":
    main()
