#!/usr/bin/env python3
"""The example studies that the page has, made from PATworks' files.

    python3 -I tools/convert_studies.py /path/to/patworks [study ...]
    python3 -I tools/convert_studies.py /path/to/patworks --check [study ...]

Writes the files of the studies named, or of all four; with --check it writes
nothing and compares those that are there. Beer is made by convert_beer.py. No
other study may be added here: see "Example studies" in the README.

  iris               web/data/iris.json
  fermentationTrain  web/data/train_spectra.csv, train_hplc.csv
  coffee             web/data/on-demand/coffee_spectra.csv.gz, coffee_labels.csv
  fermentationTest   web/data/on-demand/fermentation_spectra.csv.gz, fermentation_hplc.csv

iris.json holds the variable `study` of iris.mat as pw.datasets.readMAT() gives
it (row by row; every number survives unchanged), under the credit, the licence
and what was changed. The CSV files stay what chemotools published, byte for
byte; the large ones of spectra, in on-demand/, are packed with gzip, without a
name or a time. Those of the offline copy are not packed (web/example-studies.js
says why).

The SHA-256 of each source is compared before anything is written, and then what
the written file holds, read from the disk again: the CSV file once more, or
every array and text of iris.mat. A packed file that already holds the right one
is left as it is, so that another version of zlib never makes the repository
keep it twice. Needs SciPy for iris only.
"""
import gzip
import hashlib
import io
import json
import pathlib
import struct
import sys
import zlib

DATA = "+patworks/+datasets/data"
WEB = pathlib.Path(__file__).resolve().parents[1] / "web" / "data"
IRIS = ("studies/iris.mat", "5914b182ff74bf09f88dc7f0b96ec33fb44bb558c8743644808227f2cdcc7f91")
# Study: its files, each with the SHA-256 at chemotools (commit d6e26c5bd5e652722e74d242021f8b327de34599) and its place here.
CSV = {
    "fermentationTrain": {
        "train_spectra.csv": ("895175f56e7634795baaaf016cba269fc9f8ee448f4f443126fef0b505f8ca34", "train_spectra.csv"),
        "train_hplc.csv": ("0e3b66aa278f39607e17a4ec386167804d692b25e46fb5e6b22fb508bc6c4e71", "train_hplc.csv"),
    },
    "coffee": {
        "coffee_spectra.csv": ("540fac378bb4842e6200b951c71923f8af3b2f3ddbde69941c124fa035f27212", "on-demand/coffee_spectra.csv.gz"),
        "coffee_labels.csv": ("6574164087fc7da2c78dd9c77d1a177f1311e7a92af50d4118f641910ca11a56", "on-demand/coffee_labels.csv"),
    },
    "fermentationTest": {
        "fermentation_spectra.csv": ("31a68d3103f49728098056c4a145f4394a9d03e89df261792e5bdffef8fdb499", "on-demand/fermentation_spectra.csv.gz"),
        "fermentation_hplc.csv": ("00c9a2150c70697ac7f1a377d74fb78756100e20eb4fc24d46fd510ef844be0e", "on-demand/fermentation_hplc.csv"),
    },
}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def source(patworks, name, wanted):
    data = (patworks / DATA / name).read_bytes()
    if sha256(data) != wanted:
        raise SystemExit(f"{name} is not the file that may be added here: its SHA-256 is {sha256(data)}, not {wanted}")
    return data


def packed(data):
    """gzip without a name and with time 0. The header is written out: Python's versions differ in its last byte."""
    deflate = zlib.compressobj(9, zlib.DEFLATED, -zlib.MAX_WBITS)
    return b"\x1f\x8b\x08\x00\0\0\0\0\x02\xff" + deflate.compress(data) + deflate.flush() + struct.pack("<II", zlib.crc32(data), len(data))


def holds(path, data):
    """Whether a file here has these bytes: packed when its name says so, and then without a name or a time."""
    if not path.exists():
        return False
    there = path.read_bytes()
    if path.suffix != ".gz":
        return there == data
    try:
        return there[3:8] == bytes(5) and gzip.decompress(there) == data
    except (OSError, EOFError, zlib.error):
        return False


def mat_value(value):
    """An array of SciPy's as readMAT() gives it: { data, shape } row by row, { cells, shape } for a cell of texts."""
    if value.dtype == object:
        return {"cells": [str(cell.item()) for cell in value.ravel()], "shape": list(value.shape)}
    if value.dtype.kind != "f" or not (abs(value) < 2**53).all():
        raise SystemExit("iris.mat holds something other than numbers and cells of texts")
    return {"data": [int(v) if v == int(v) else v for v in value.ravel().tolist()], "shape": list(value.shape)}


def iris(patworks):
    import numpy as np
    import scipy.io

    file, digest = IRIS
    study = scipy.io.loadmat(io.BytesIO(source(patworks, file, digest)))["study"][0, 0]
    about = {
        "name": "iris",
        "description": "Length and width of the sepals and petals of 150 iris flowers, 50 of each of three species, in cm",
        "credit": "R. A. Fisher and Edgar Anderson",
        "citation": "Fisher, R. (1936). Iris [Dataset]. UCI Machine Learning Repository. https://doi.org/10.24432/C56C76",
        "licence": "Creative Commons Attribution 4.0 International (CC BY 4.0), https://creativecommons.org/licenses/by/4.0/",
        "changes": "Written as JSON, with the species numbered 1 to 3 and named without the word Iris. No measurement is changed, and no row moved.",
        "source": f"bezdekIris.data of https://archive.ics.uci.edu/dataset/53/iris, by way of PATworks' {DATA}/{file}",
        "sourceSha256": digest,
        "format": "study: the variable of that name in iris.mat, each field an array of numbers (data) or texts (cells), row by row, with its shape",
    }
    fields = {name: mat_value(study[name]) for name in study.dtype.names}
    line = lambda name, value: f"{json.dumps(name)}: {json.dumps(value, ensure_ascii=False, separators=(',', ':'))}"
    text = "{\n %s,\n \"study\": {\n  %s\n }\n}\n" % (",\n ".join(line(*item) for item in about.items()), ",\n  ".join(line(*item) for item in fields.items()))
    for name, field in json.loads(text)["study"].items():
        value = study[name]
        same = [cell.item() for cell in value.ravel()] == field["cells"] if "cells" in field else np.array_equal(np.array(field["data"], dtype=np.float64).reshape(field["shape"]), value)
        if not same or field["shape"] != list(value.shape):
            raise SystemExit(f"{name} of iris.mat does not survive as JSON")
    return {"iris.json": text.encode()}


def main():
    names = [arg for arg in sys.argv[2:] if arg != "--check"]
    only_check = "--check" in sys.argv[2:]
    studies = ["iris", *CSV]
    if len(sys.argv) < 2 or not set(names) <= set(studies):
        raise SystemExit(f"usage: python3 -I tools/convert_studies.py <checkout of PATworks> [--check] [{' | '.join(studies)} ...]")
    patworks = pathlib.Path(sys.argv[1])
    wrong = 0
    for study in names or studies:
        files = iris(patworks) if study == "iris" else {place: source(patworks, file, digest) for file, (digest, place) in CSV[study].items()}
        for place, data in files.items():
            path = WEB / place
            right = holds(path, data)
            said = "is as it was"
            if not right and not only_check:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(packed(data) if path.suffix == ".gz" else data)
                right = holds(path, data)
                said = "written"
            wrong += not right
            size = f", {path.stat().st_size} bytes, SHA-256 {sha256(path.read_bytes())}" if path.exists() else ""
            print(f"{study}: web/data/{place} {said if right else 'does not hold what PATworks has' if size else 'is not there'}{size}")
    if wrong:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
