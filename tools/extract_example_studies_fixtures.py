#!/usr/bin/env python3
"""What PATworks' catalogue says of its example studies, and the hashes of their files.

    python3 -I tools/extract_example_studies_fixtures.py /path/to/patworks

Reads `+patworks/+datasets/data/studies/catalog.json` for the eight studies of
load() and loadStudy() (file, size, SHA-256, source, authors, citation), compares each
size and hash with the file itself, and takes the same of the six CSV files of
loadCoffee(), loadFermentationTrain() and loadFermentationTest(), which no
catalogue lists. Of the tables of numbers among these it takes
`asNumbers` too: what NumPy reads in them, as the shape and the SHA-256 of the
doubles, row by row (the axis of spectra is the first row). No value of a study is
written: sizes, hashes and texts only.

Writes tools/fixtures/example_studies_patworks.json, read by
tools/check_example_studies.mjs.
"""
import hashlib
import io
import json
import pathlib
import subprocess
import sys

import numpy as np

COMMIT = "004e1f45ea3ed8004a0a8410982dfc1739e4fd75"
DATA = "+patworks/+datasets/data"
CSV = {
    "coffee": ["coffee_spectra.csv", "coffee_labels.csv"],
    "fermentationTrain": ["train_spectra.csv", "train_hplc.csv"],
    "fermentationTest": ["fermentation_spectra.csv", "fermentation_hplc.csv"],
}

# How many lines stand above the numbers.
NUMBERS = {"coffee_spectra.csv": 0, "train_spectra.csv": 0, "train_hplc.csv": 1, "fermentation_spectra.csv": 0, "fermentation_hplc.csv": 1}

root = pathlib.Path(sys.argv[1])


def upstream(path):
    return subprocess.run(["git", "-C", str(root), "show", f"{COMMIT}:{path}"], check=True, capture_output=True).stdout


def known(path):
    data = upstream(path)
    return {"folder": path.rsplit("/", 1)[0], "file": path.rsplit("/", 1)[1], "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def as_numbers(file):
    values = np.loadtxt(io.BytesIO(upstream(f"{DATA}/{file}")), delimiter=",", skiprows=NUMBERS[file], ndmin=2)
    return {"shape": values.shape, "sha256": hashlib.sha256(values.astype("<f8").tobytes()).hexdigest()}


studies = {}
for study in json.loads(upstream(f"{DATA}/studies/catalog.json"))["Studies"]:
    file = known(f"{DATA}/studies/{study['File']}")
    if (file["bytes"], file["sha256"]) != (study["Bytes"], study["SHA256"]):
        sys.exit(f"{study['File']} is not the file its catalogue describes")
    studies[study["Name"]] = {**file, "task": study["Task"], "authors": study["Authors"], "sourceURL": study["SourceURL"], "citation": study["Citation"], "terms": study["Terms"]}
for name, files in CSV.items():
    first, *others = [known(f"{DATA}/{file}") for file in files]
    studies[name] = {**first, "others": [{key: other[key] for key in ("file", "bytes", "sha256")} for other in others]}
    if numbers := {file: as_numbers(file) for file in files if file in NUMBERS}:
        studies[name]["asNumbers"] = numbers

out = pathlib.Path(__file__).resolve().parent / "fixtures" / "example_studies_patworks.json"
out.write_text(json.dumps({"generator": "tools/extract_example_studies_fixtures.py", "patworksCommit": COMMIT, "studies": studies}, indent=1, ensure_ascii=False) + "\n")
print(f"{len(studies)} studies: {out.relative_to(out.parents[2])}")
