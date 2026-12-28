#!/usr/bin/env python3
"""What PATworks' eight .mat files hold, for tools/check_own_studies.mjs.

    python3 -I tools/make_own_studies_reference.py /path/to/patworks out.json [/path/to/granules]

The files are the ones in +patworks/+datasets/data/studies of a checkout of
PATworks. Most of them may not be passed on, so out.json is no part of this
repository: write it to a temporary folder. It has no values either, only the
size and the SHA-256 of each array and list of texts.

`files`: every array and text, by its name in the file. The numbers, texts,
cells and structs are read by SciPy's loadmat(). MATLAB's strings are not among
what SciPy reads; it does give the part of the file that holds them
(`__function_workspace__`), which is a MAT file in itself. That is read by SciPy
as well, and the strings are looked up in it here. Where the package mat-io is
installed (PyPI, 1.0.2), what it reads is compared with that too, and the last
line says so.

`datasets`: the tablets, barley, straw, corn and glucose as PATworks'
patworks.datasets.load gives them, written from load.m and not from the code of
this repository. With the folder of the four files of the granules, which PATworks
has not either, `granules`: what its loadBjerringGranules.m gives, likewise.
"""
import hashlib
import importlib.util
import io
import json
import pathlib
import re
import sys

import numpy as np
import scipy.io
from scipy.io.matlab import MatlabOpaque

FOLDER = pathlib.Path(sys.argv[1]) / "+patworks/+datasets/data/studies"
NAMES = ["barley", "beer", "corn", "dorrit", "glucose", "iris", "straw", "tablets"]


def of_numbers(v):
    """The size of an array and the SHA-256 of its numbers as doubles, row by row (every NaN the same)."""
    values = np.ascontiguousarray(v, dtype="<f8").copy()
    values[np.isnan(values)] = np.nan
    return {"shape": list(v.shape), "sha256": hashlib.sha256(values.tobytes()).hexdigest()}


def of_texts(texts, shape=None):
    """The same of texts, None for one that is missing."""
    data = "\0".join("\1" if text is None else text for text in texts)
    return {"shape": list(shape or [len(texts)]), "sha256": hashlib.sha256(data.encode()).hexdigest()}


def strings_of(workspace):
    """The string arrays in a file's part for objects, by the number of the object: its texts row by row, its size."""
    content = workspace.ravel().astype(np.uint8).tobytes()
    first = content[8:16 + int.from_bytes(content[12:16], "little")]  # (its first matrix; it has no name)
    held = scipy.io.loadmat(io.BytesIO(b"MATLAB 5.0".ljust(124) + b"\0\1IM" + first))["__function_workspace__"]
    cells = held[0, 0]["MCOS"].ravel()[0]["_ObjectMetadata"].ravel()
    table = cells[0].ravel().tobytes()
    version, _, *places = np.frombuffer(table[:40], "<u4")
    assert version == 4, version
    names = table[40:places[0]].split(b"\0")
    classes, saved, objects = (np.frombuffer(table[a:b], "<u4") for a, b in zip(places, places[1:4]))
    lists = []
    at = 0
    while at < len(saved):
        count = int(saved[at])
        lists.append(saved[at + 1:at + 1 + 3 * count].reshape(count, 3))
        at += 1 + 3 * count + (1 + 3 * count) % 2
    found = {}
    for number, (kind, _, _, listed, _, _) in enumerate(objects.reshape(-1, 6)):
        if number == 0 or names[classes.reshape(-1, 4)[kind][1] - 1] != b"string":
            continue
        ((name, what, value),) = lists[listed]
        assert names[name - 1] == b"any" and what == 1
        words = cells[2 + value].ravel()
        assert words.dtype == np.uint64 and words[0] == 1
        shape = [int(n) for n in words[2:2 + int(words[1])]]
        lengths = words[2 + len(shape):2 + len(shape) + int(np.prod(shape))]
        letters = words[2 + len(shape) + len(lengths):].tobytes()
        texts, at = [], 0
        for length in map(int, lengths):
            missing = length == 2 ** 64 - 1
            texts.append(None if missing else letters[at:at + 2 * length].decode("utf-16-le"))
            at += 0 if missing else 2 * length
        found[number] = (np.array(texts, dtype=object).reshape(shape, order="F"), shape)
    return found


def walk(v, path, strings, into):
    if isinstance(v, MatlabOpaque):
        assert v.ravel()[0]["_Class"] in ("string", b"string"), (path, v.ravel()[0]["_Class"])
        texts, shape = strings[int(v.ravel()[0]["_ObjectMetadata"].ravel()[4])]
        into[path] = of_texts(list(texts.ravel(order="C")), shape)
    elif v.dtype.names:
        for k, item in enumerate(v.ravel(order="C")):
            for name in v.dtype.names:
                walk(item[name], f"{path}{'' if v.size == 1 else f'({k})'}.{name}", strings, into)
    elif v.dtype == object:
        for k, item in enumerate(v.ravel(order="C")):
            walk(item, f"{path}{{{k}}}", strings, into)
    elif v.dtype.kind == "U":
        into[path] = of_texts([str(row) for row in v.ravel()] or [""])
    else:
        assert v.dtype.kind in "fiub", (path, v.dtype)
        into[path] = of_numbers(v)


def tablets(s, text):
    """load("tablets") of load.m, lines 73-96: the rows, the columns of Samples, the axis and Info."""
    transfer = s["TransferStandards"][0, 0]
    rows = transfer["CalibrationRowsInX"].ravel().astype(int) - 1
    blocks = [s["X"], s["XTest"], s["XTest2"], transfer["Primary"], transfer["Secondary"]]
    counts = [len(block) for block in blocks]
    responses = [s["y"], s["yTest"], s["yTest"], transfer["y"], transfer["y"]]
    own, test = text("SampleIDs"), text("TestSampleIDs")
    measured = [s["Responses"], s["TestResponses"], s["TestResponses"], s["Responses"][rows], s["Responses"][rows]]
    return {
        "X": of_numbers(np.vstack(blocks)),
        "Y": of_numbers(np.concatenate([np.ravel(y) for y in responses])),
        "Axis": of_numbers(s["XAxis"].ravel()),
        "SampleID": of_texts(list(np.concatenate([own, test, test, own[rows], own[rows]]))),
        "Role": of_texts(list(np.repeat(["calibration", "test", "test", "transfer", "transfer"], counts))),
        "Instrument": of_numbers(np.repeat([1, 1, 2, 1, 2], counts)),
        "Weight": of_numbers(np.concatenate([m[:, 0] for m in measured])),
        "Hardness": of_numbers(np.concatenate([m[:, 1] for m in measured])),
        "labels": of_texts(["Wavelength", text("XAxisUnits")[0], "API", "mg", "mg", "kp", "Absorbance"]),
        "Info": of_numbers(np.array([s["ReferenceUncertainty"].item(), float(s["NominalAssay"].item())])),
    }


def assayed_or_not(s, text):
    """load("barley") and load("straw"), lines 107-116: the assayed rows, then the others with NaN and the ids U1, U2, ..."""
    known, unknown = len(s["X"]), len(s["XUnassayed"])
    out = {
        "X": of_numbers(np.vstack([s["X"], s["XUnassayed"]])),
        "Y": of_numbers(np.concatenate([s["y"].ravel(), np.full(unknown, np.nan)])),
        "Axis": of_numbers(s["XAxis"].ravel()),
        "SampleID": of_texts([*text("SampleIDs"), *(f"U{k}" for k in range(1, unknown + 1))]),
        "Role": of_texts(["calibration"] * known + ["unassayed"] * unknown),
        "labels": of_texts(["Wavelength", text("XAxisUnits")[0], text("ResponseNames")[0], text("ResponseUnits")[0], "Absorbance"]),
    }
    if "GrowthLocation" in s.dtype.names:
        out["GrowthLocation"] = of_texts([*text("GrowthLocation"), *[None] * unknown])
    return out


def corn(s, text):
    """load("corn"), lines 97-106: the blocks m5, mp5 and mp6 below each other, with the four responses three times."""
    names = ["m5", "mp5", "mp6"]
    blocks = [s["Blocks"][0, 0][name] for name in names]
    n = len(s["X"])
    return {
        "X": of_numbers(np.vstack(blocks)),
        "Y": of_numbers(np.vstack([s["Responses"]] * 3).ravel()),
        "Axis": of_numbers(s["XAxis"].ravel()),
        "SampleID": of_texts([str(cell.item()) if hasattr(cell, "item") else str(cell) for cell in s["SampleIDs"].ravel()] * 3),
        "Role": of_texts(["calibration"] * (3 * n)),  # (load.m gives none; here every row has one)
        "Instrument": of_texts(list(np.repeat(names, n))),
        "labels": of_texts(["Wavelength", str(s["XAxisUnits"].item()), *[str(cell.item()) for cell in s["ResponseNames"].ravel()], *[str(cell.item()).replace("dataset units", "") for cell in s["ResponseUnits"].ravel()], "Absorbance"]),
    }


def glucose(s, text):
    """load("glucose"), lines 117-126 and 152-167: each SampleID once, at the place of its first row, with the mean of its references."""
    ids, y, sets = list(text("SampleIDs")), s["y"].ravel(), s["BatchID"].ravel().astype(float)
    rows = {}
    for row, name in enumerate(ids):
        rows.setdefault(name, []).append(row)
    first = [at[0] for at in rows.values()]
    twice = [(name, at) for name, at in rows.items() if len(at) == 2]
    assert max(map(len, rows.values())) == 2 and all(np.array_equal(s["X"][a], s["X"][b]) for _, (a, b) in twice)
    units = text("XAxisUnits")[0]
    return {
        "X": of_numbers(s["X"][first]),
        "Y": of_numbers(np.array([y[at].mean() for at in rows.values()])),
        "Axis": of_numbers(s["XAxis"].ravel()),
        "SampleID": of_texts(list(rows)),
        "Role": of_texts(["calibration"] * len(rows)),  # (load.m gives none; here every row has one)
        "Batch": of_texts([re.sub(r"^([A-Za-z]+[0-9]+).*$", r"\1", name).lower() for name in rows]),
        "Set": of_numbers(sets[first]),
        "NumReferences": of_numbers(np.array([len(at) for at in rows.values()], dtype=float)),
        "labels": of_texts(["Wavenumber" if "cm" in units.lower() and "-1" in units else "Wavelength", units, text("ResponseNames")[0], text("ResponseUnits")[0], "Raman intensity"]),
        "AveragedIDs": of_texts([name for name, _ in twice]),
        "AveragedReferences": of_numbers(np.array([[a + 1, b + 1, y[a], y[b], sets[a], sets[b]] for _, (a, b) in twice])),
    }


def granules(folder):
    """loadBjerringGranules.m, lines 34-74: each vial, in the order of the ids, with the mean of its three scans."""
    view = {}
    for state in ["ambient_moisture", "moisture_controlled"]:
        name = f"Granules_NIR_data_{state}"
        d = scipy.io.loadmat(folder / f"{name}.mat")[name][0, 0]
        name = f"Granules_API_reference_{state}"
        reference = scipy.io.loadmat(folder / f"{name}.mat")[name].ravel().astype(float)
        rows, cols = (d["include"][axis, 0].ravel().astype(int) - 1 for axis in (0, 1))
        labels, roles = ([str(text).strip() for text in d["label"][0, 0, k].ravel()] for k in (0, 1))
        assert str(d["label"][0, 1, 1][0]).strip().lower() == "role"
        scans = [(*re.fullmatch(r"(RH[^_]+)_(.+_v[0-9]+)\.([0-9]+)", labels[row]).groups(), row) for row in rows]
        ids = sorted({vial for _, vial, _, _ in scans})
        of = {vial: [scan for scan in scans if scan[1] == vial] for vial in ids}
        for three in of.values():
            assert sorted(scan[2] for scan in three) == ["0", "1", "2"]
            assert all(len(set(values)) == 1 for values in ([scan[0] for scan in three], [roles[scan[3]] for scan in three], [reference[scan[3]] for scan in three]))
        first = [of[vial][0][3] for vial in ids]
        view[state] = {
            "ID": ids, "Role": [roles[row] for row in first], "Humidity": [of[vial][0][0] for vial in ids], "Y": reference[first],
            "Axis": d["axisscale"][1, 0].ravel().astype(float)[cols], "X": np.array([d["data"][[scan[3] for scan in of[vial]]][:, cols].astype(float).sum(axis=0) / 3 for vial in ids]),
        }
    a, b = view.values()
    assert a["ID"] == b["ID"] and np.array_equal(a["Y"], b["Y"]) and np.array_equal(a["Axis"], b["Axis"]) and set(b["Role"]) <= {"Cal", "Test"}
    return {state: {
        "X": of_numbers(spectra), "Y": of_numbers(b["Y"]), "Axis": of_numbers(b["Axis"]), "ID": of_texts(b["ID"]),
        "Role": of_texts([{"Cal": "calibration", "Test": "test"}[role] for role in b["Role"]]), "HumidityCode": of_texts(b["Humidity"]),
    } for state, spectra in [("ambient", a["X"]), ("controlled", b["X"])]}


AS_DATASET = {"tablets": tablets, "barley": assayed_or_not, "straw": assayed_or_not, "glucose": glucose, "corn": corn}
files = {}
datasets = {}
matio = importlib.util.find_spec("matio") and __import__("matio")
agree = total = 0
for name in NAMES:
    raw = (FOLDER / f"{name}.mat").read_bytes()
    read = scipy.io.loadmat(FOLDER / f"{name}.mat", uint16_codec="utf-16-le")
    strings = strings_of(read["__function_workspace__"]) if "__function_workspace__" in read else {}
    values = {}
    for key, v in read.items():
        if not key.startswith("__"):
            walk(v, key, strings, values)
    if name in AS_DATASET:
        study = read["study"][0, 0]
        datasets[name] = AS_DATASET[name](study, lambda field: strings[int(study[field].ravel()[0]["_ObjectMetadata"].ravel()[4])][0].ravel(order="F"))
    files[name] = {"sha256": hashlib.sha256(raw).hexdigest(), "strings": len(strings), "values": values}
    if matio and strings:
        other = matio.load_from_mat(str(FOLDER / f"{name}.mat"))["study"][0, 0]
        for key in other.dtype.names:
            if other[key].dtype.kind == "T":
                total += 1
                agree += of_texts([None if isinstance(text, float) else str(text) for text in other[key].ravel(order="C")], other[key].shape) == values[f"study.{key}"]
assert agree == total, f"mat-io reads {total - agree} of {total} string arrays otherwise"

own = {"granules": granules(pathlib.Path(sys.argv[3]))} if len(sys.argv) > 3 else {}
pathlib.Path(sys.argv[2]).write_text(json.dumps({"files": files, "datasets": datasets, **own}) + "\n")
print(f"{len(files)} files with {sum(len(f['values']) for f in files.values())} arrays and texts, {sum(f['strings'] for f in files.values())} of them strings; " + (f"mat-io reads the same {total} string arrays" if matio else "mat-io is not installed, so the strings were not compared with it"))
