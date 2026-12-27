#!/usr/bin/env python3
"""Write the MAT files that tools/check_mat.mjs reads, and what is in them.

    python3 -I tools/make_mat_fixtures.py /path/to/patworks

Needs SciPy, and for the strings of MATLAB the package mat-io 1.0.2 (PyPI,
BSD-3-Clause, https://github.com/foreverallama/matio) with h5py and pandas; to
check the files (tools/check_mat.mjs) none of them is needed.

Writes tools/fixtures/mat/*.mat and expected.json. All numbers are made up here;
no file and no value of a study is among them. Four kinds of file:

- written by SciPy's savemat(): every class it can write, packed and not, with
  awkward doubles, arrays of three and four dimensions, empty ones, cells and
  structs in each other, an object of the old kind, complex and sparse numbers;
- written here byte by byte from "MAT-File Level 5 File Format" (MathWorks), for
  what MATLAB writes and SciPy does not: numbers in a narrower type than their
  class, elements that fit in their own tag, text in 16 bits, empty cells
  without any content, function handles, objects of today's MATLAB (string,
  table) with their subsystem, variables packed and not in one file;
- written by mat-io: MATLAB's strings, which SciPy neither writes nor reads,
  alone, in structs and in cells, and beside a table and dates, and a study with
  made-up numbers in the layout of PATworks' tablets.mat; one file that mat-io
  cannot write, of no texts at all, is put together here and read by mat-io;
- PATworks' own fixture tests/fixtures/granule_legacy_objects.mat (MIT licence;
  two synthetic objects of class `dataset`, made by the script beside it).

What a file holds is what SciPy's loadmat() reads in it, an independent reader,
written down in the form that readMAT() documents; for strings it is what mat-io
reads. For the files made here it is also compared with what they were made from.
"""
import importlib.metadata
import itertools
import json
import math
import pathlib
import struct
import subprocess
import sys
import warnings
import zlib

import matio
import numpy as np
import pandas as pd
import scipy
import scipy.io
import scipy.sparse
from scipy.io.matlab import MatlabFunction, MatlabObject, MatlabOpaque

COMMIT = "004e1f45ea3ed8004a0a8410982dfc1739e4fd75"
OUT = pathlib.Path(__file__).resolve().parent / "fixtures" / "mat"
MATIO = importlib.metadata.version("mat-io")
HEAD = b"MATLAB 5.0 MAT-file, made by tools/make_mat_fixtures.py"
OUT.mkdir(exist_ok=True)
expected = {}


# ------------------------------------------------------- what SciPy reads

def number(v):
    """A double as JSON holds it; what JSON has no number for is its name."""
    v = float(v)
    if math.isnan(v):
        return "NaN"
    if math.isinf(v):
        return "Infinity" if v > 0 else "-Infinity"
    return "-0" if v == 0 and math.copysign(1, v) < 0 else v


def texts(v):
    """A string array of mat-io in the form of readMAT(), its texts under `texts`; a missing one is None."""
    each = [None if isinstance(text, float) else str(text) for text in v.ravel(order="C")]
    return each[0] if len(each) == 1 else {"texts": each, "shape": list(v.shape)}


def tree(v, typed, other=None):
    """
    A value of loadmat() in the form of readMAT(); a struct is { struct: its
    fields }. `typed` is the same value read with mat_dtype=True, which alone
    says what is logical (and drops the second part of complex numbers), and
    `other` what mat-io reads, for the strings.
    """
    if isinstance(v, MatlabOpaque):
        name = v.ravel()[0]["_Class"]
        name = name.decode() if isinstance(name, bytes) else str(name)
        return texts(other) if name == "string" and other is not None else {"unsupported": name}
    if isinstance(v, MatlabFunction):
        return {"unsupported": "function_handle"}
    if scipy.sparse.issparse(v):
        return {"unsupported": "sparse"}
    if v.dtype.names:
        items = [{"struct": {name: tree(item[name], same[name], None if third is None else third[name]) for name in v.dtype.names}} for item, same, third in together(v, typed, other)]
        value = items[0] if v.size == 1 else {"items": items, "shape": list(v.shape)}
        return {"class": v.classname, "fields": value} if isinstance(v, MatlabObject) else value
    if v.dtype == object and v.size and all(item is None for item in v.ravel()):
        return {"struct": {}}  # (a struct without fields)
    if v.dtype == object:
        return {"cells": [tree(*items) for items in together(v, typed, other)], "shape": list(v.shape)}
    if v.dtype.kind == "U":
        rows = [str(row) for row in v.ravel()]
        return "" if not rows else rows[0] if len(rows) == 1 else rows
    if v.dtype.kind == "c":
        return {"unsupported": "complex"}
    if v.dtype.kind in "iu" and v.dtype.itemsize == 8 and any(int(float(x)) != int(x) for x in v.ravel()):
        return {"unsupported": "64-bit integers beyond 2^53, which a number here cannot hold"}
    # (An element without any content is [] in MATLAB, 0 x 0; SciPy gives it one row.)
    shape = [0, 0] if v.shape == (1, 0) and v.dtype == np.float64 else list(v.shape)
    return {"data": [number(x) for x in v.ravel(order="C")], "shape": shape, **({"logical": True} if typed.dtype.kind == "b" else {})}


def together(v, typed, other):
    return zip(v.ravel(order="C"), typed.ravel(order="C"), itertools.repeat(None) if other is None else other.ravel(order="C"))


def record(name, made=None, how="", strings=False):
    """The expected values of a file, held to what it was made from where that is numbers. `strings`: with those that mat-io reads."""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")  # (complex numbers with mat_dtype; how sparse ones will be given)
        read, typed = [{key: v for key, v in scipy.io.loadmat(OUT / name, mat_dtype=mat_dtype, uint16_codec="utf-16-le").items() if not key.startswith("__")} for mat_dtype in (False, True)]
    for key, v in (made or {}).items():
        if isinstance(v, np.ndarray) and v.dtype.kind in "fiub" and not np.array_equal(read[key], v, equal_nan=v.dtype.kind == "f"):
            sys.exit(f"{name}, {key}: SciPy reads {read[key]!r}, not {v!r}")
    other = matio.load_from_mat(str(OUT / name)) if strings else {}
    expected[name] = {"how": how, "variables": {key: tree(v, typed[key], other.get(key)) for key, v in read.items()}}


# ------------------------------------------------------- written by SciPy

def cells(shape, *values):
    out = np.empty(shape, dtype=object)
    for index, v in zip(np.ndindex(shape), values):
        out[index] = v
    return out


def structs(shape, names, *rows):
    out = np.empty(shape, dtype=[(name, object) for name in names])
    for index, row in zip(np.ndindex(shape), rows):
        out[index] = tuple(row)
    return out


big = np.arange(1, 61, dtype=float).reshape(3, 4, 5)
everything = {
    "awkward": np.array([[math.nan, math.inf, -math.inf], [-0.0, 5e-324, 1.7976931348623157e308], [0.1, 1 / 3, -1e-300]]),
    "one": np.array([[42.5]]),
    "row": np.array([[1.0, 2.0, 3.0]]),
    "column": np.array([[1.0], [2.0], [3.0]]),
    "three": big,
    "four": np.arange(48, dtype=float).reshape(2, 3, 2, 4) / 7,
    "none": np.zeros((0, 0)),
    "noRows": np.zeros((0, 3)),
    "single": np.array([[0.1, -2.5, 3e38]], dtype=np.float32),
    "int8": np.array([[-128, 127]], dtype=np.int8), "uint8": np.array([[0, 255], [1, 2]], dtype=np.uint8),
    "int16": np.array([[-32768, 32767]], dtype=np.int16), "uint16": np.array([[0, 65535]], dtype=np.uint16),
    "int32": np.array([[-2147483648, 2147483647]], dtype=np.int32), "uint32": np.array([[0, 4294967295]], dtype=np.uint32),
    "int64": np.array([[-9007199254740992, 9007199254740992, 1 << 62]], dtype=np.int64),
    "uint64": np.array([[0, 9007199254740991]], dtype=np.uint64),
    "uint64Large": np.array([[1, 9007199254740993]], dtype=np.uint64),
    "yes": np.array([[True, False], [False, False]]),
    "word": "nm", "empty": "", "letters": "µm Å é 吸光度", "smile": "a\U0001F600b",
    "words": np.array(["one", "three", "a b"]),
    "cell": cells((2, 3), np.array([[1.0, 2.0]]), "text", cells((1, 2), "in", np.array([[7.0]])), np.zeros((0, 0)), np.array([[True]]), structs((1, 1), ["a"], [np.array([[1.0]])])),
    "noCells": np.empty((0, 2), dtype=object),
    "study": structs((1, 1), ["X", "name", "Blocks", "__proto__", "constructor"], [big[0], "made up", structs((1, 1), ["m5", "mp5"], [big[1], big[2]]), np.array([[9.0]]), "a field"]),
    "list": structs((2, 2), ["id", "v"], *[[f"S{k}", np.array([[float(k)]])] for k in range(4)]),
    "object": MatlabObject(structs((1, 1), ["data", "label"], [big[:, :, 0], cells((2, 1), "rows", "columns")]), "dataset"),
    "complex": np.array([[1 + 2j, 3.0]]),
    "sparse": scipy.sparse.csc_matrix(np.eye(3)),
    "last": np.array([[1.0]]),
}
for name, packed in (("scipy_v7.mat", True), ("scipy_v6.mat", False)):
    scipy.io.savemat(OUT / name, everything, do_compression=packed)
    data = (OUT / name).read_bytes()
    (OUT / name).write_bytes(HEAD.ljust(116) + data[116:])  # (without the date)
    record(name, everything, f"savemat() of SciPy, {'packed' if packed else 'not packed'}")


# --------------------------------------------------- written byte by byte

INT8, UINT8, INT16, UINT16, INT32, UINT32, SINGLE, DOUBLE, INT64, UINT64 = 1, 2, 3, 4, 5, 6, 7, 9, 12, 13
KIND = {INT8: "b", UINT8: "B", INT16: "h", UINT16: "H", INT32: "i", UINT32: "I", SINGLE: "f", DOUBLE: "d", INT64: "q", UINT64: "Q"}
CLASS = {"cell": 1, "struct": 2, "object": 3, "char": 4, "sparse": 5, "double": 6, "single": 7, "int8": 8, "uint8": 9, "int16": 10, "uint16": 11, "int32": 12, "uint32": 13, "int64": 14, "uint64": 15, "function": 16, "opaque": 17}


def element(kind, data, order="<"):
    """One element: in its own tag when it is that short, as MATLAB writes it."""
    if 0 < len(data) <= 4:
        return struct.pack(order + "I", len(data) << 16 | kind) + data.ljust(4, b"\0")
    return struct.pack(order + "II", kind, len(data)) + data + b"\0" * (-len(data) % 8)


def stored(kind, values, order="<"):
    return element(kind, struct.pack(f"{order}{len(values)}{KIND[kind]}", *values), order)


def matrix(cls, dims, name, *parts, flags=0, order="<"):
    head = stored(UINT32, [CLASS[cls] | flags, 0], order)
    if dims is not None:
        head += stored(INT32, dims, order)
    body = head + element(INT8, name.encode(), order) + b"".join(parts)
    return struct.pack(order + "II", 14, len(body)) + body


def packed(data):
    data = zlib.compress(data, 9)
    return struct.pack("<II", 15, len(data)) + data


def header(offset=None, order="<"):
    return HEAD.ljust(116) + (b" " * 8 if offset is None else struct.pack(order + "Q", offset)) + (b"\0\1IM" if order == "<" else b"\1\0MI")


def fields(names, *values, width=32):
    return stored(INT32, [width]) + element(INT8, b"".join(n.encode().ljust(width, b"\0") for n in names)) + b"".join(values)


EMPTY = struct.pack("<II", 14, 0)
LOGICAL, COMPLEX, GLOBAL = 0x200, 0x800, 0x400
narrow = {kind: values for kind, values in ((UINT8, [0, 1, 2, 3, 4, 255]), (INT8, [-1, 1]), (INT16, [-300, 300, 5, 6]), (UINT16, [65535, 1, 2]), (INT32, [-70000, 70000, 3]), (UINT32, [4294967295, 1]), (SINGLE, [0.5, -0.25, 8.0]))}
tags = {INT8: "int8", UINT8: "uint8", INT16: "int16", UINT16: "uint16", INT32: "int32", UINT32: "uint32", SINGLE: "single"}
variables = [matrix("double", [1, len(v)], f"as_{tags[kind]}", stored(kind, v)) for kind, v in narrow.items()]
variables += [
    matrix("double", [2, 3], "columns", stored(UINT8, [1, 2, 3, 4, 5, 6])),  # 1 3 5; 2 4 6
    matrix("double", [1, 1], "shared", stored(DOUBLE, [2.5]), flags=GLOBAL),
    matrix("uint8", [1, 3], "mask", stored(UINT8, [1, 0, 1]), flags=LOGICAL),
    matrix("double", [1, 2], "complex", stored(UINT8, [1, 2]), stored(UINT8, [3, 4]), flags=COMPLEX),
    matrix("char", [1, 2], "unit", stored(UINT16, [110, 109])),
    matrix("char", [1, 8], "wide", stored(UINT16, [ord(c) for c in "µm Å 吸光度"][:8])),
    matrix("char", [2, 3], "ids", stored(UINT16, [ord(c) for c in "ST121a"])),  # "S11", "T2a"
    matrix("char", [1, 4], "ascii", stored(UINT8, list(b"abcd"))),
    matrix("char", [2, 2], "utf8", element(16, "aéb ".encode())),  # "ab", "é "
    matrix("char", [0, 0], "nothing", element(UINT16, b"")),
    matrix("cell", [2, 2], "mixed", EMPTY, matrix("char", [1, 1], "", stored(UINT16, [88])), matrix("double", [1, 1], "", stored(UINT8, [7])), EMPTY),
    matrix("struct", [1, 1], "bare", fields([])),
    matrix("struct", [1, 1], "short", fields(["a", "bcd"], EMPTY, matrix("double", [1, 1], "", stored(INT16, [-9])), width=4)),
    matrix("struct", [1, 2], "pair", fields(["k"], *[matrix("double", [1, 1], "", stored(UINT8, [k])) for k in (1, 2)])),
    matrix("function", [1, 1], "handle", matrix("struct", [1, 1], "", fields(["x"], EMPTY))),
    # A size without letters, as in files that other programs wrote (SciPy keeps one, nasty_duplicate_fieldnames.mat): blanks.
    matrix("char", [1, 1], "blank", element(UINT16, b"")),
    matrix("struct", [1, 1], "channel", fields(["Units", "Data"], matrix("char", [1, 1], "", element(UINT16, b"")), matrix("double", [1, 2], "", stored(UINT8, [8, 9])))),
    matrix("char", [2, 3], "blanks", element(16, b"")),
    # Fields of one name, which that file has too: SciPy counts them.
    matrix("struct", [1, 1], "twice", fields(["a", "b", "a", "a"], *[matrix("double", [1, 1], "", stored(UINT8, [k])) for k in (1, 2, 3, 4)])),
]
(OUT / "bytes.mat").write_bytes(header() + b"".join(packed(v) if k % 2 else v for k, v in enumerate(variables)))
record("bytes.mat", {"columns": np.array([[1.0, 3, 5], [2, 4, 6]]), **{f"as_{tags[kind]}": np.array([v], dtype=float) for kind, v in narrow.items()}}, "byte by byte: narrow storage, short elements, 16-bit text, packed and not in turn")


def opaque(name, cls, *ids):
    return matrix("opaque", None, name, element(INT8, b"MCOS"), element(INT8, cls.encode()), matrix("uint32", [6, 1], "", stored(UINT32, [0xDD000000, 2, 1, 1, *ids])))


front = [
    matrix("double", [1, 2], "x", stored(UINT8, [1, 2])), opaque("text", "string", 1, 1),
    matrix("struct", [1, 1], "study", fields(["ids", "y"], opaque("", "string", 2, 1), matrix("double", [1, 1], "", stored(UINT8, [3])))),
    opaque("t", "table", 3, 2),
]
back = matrix("double", [1, 1], "after", stored(UINT8, [4]))
subsystem = matrix("uint8", [1, 8], "", stored(UINT8, [0, 1, 73, 77, 0, 0, 0, 0]))  # (its content is not read)
for name, wrap in (("objects_v7.mat", packed), ("objects_v6.mat", lambda v: v)):
    body = b"".join(map(wrap, front))
    (OUT / name).write_bytes(header(128 + len(body)) + body + wrap(subsystem) + wrap(back))
    record(name, how="byte by byte: objects of today's MATLAB, whose content is in the subsystem")

# ------------------------------------------------- MATLAB's strings, by mat-io

TEXT = np.dtypes.StringDType(na_object=np.nan)


def string(*rows):
    return np.array(rows, dtype=TEXT)


several = string(["Å 1", "", "a longer text \U0001F600"], ["x", np.nan, "z"])
cube = np.array([[["a", "bb"], ["ccc", ""]], [["吸光度", "e"], ["f", "g\0h"]]], dtype=TEXT)
strings = {
    "one": string(["nm"]), "several": several, "row": string(["m5", "mp5", "mp6"]), "column": string(["S1"], ["S1"], ["S2"], ["S10"]),
    "empty": string([""]), "missing": string([np.nan]), "cube": cube, "number": big[0],
    "study": {"X": big[0], "ids": string(["S1"], ["S1"], ["S2"]), "unit": string(["cm^-1"]), "inner": {"names": string(["weight", "hardness"])}},
    "cell": cells((1, 3), string(["in a cell"]), np.array([[7.0]]), several),
    "last": string(["the last"]),
}
objects = {
    "before": string(["read"]), "table": pd.DataFrame({"a": [1.0, 2.0], "b": np.array(["x", "y"], dtype=TEXT)}),
    "times": np.array([["2026-01-31", "2026-02-01"]], dtype="datetime64[ms]"), "study": {"t": pd.DataFrame({"c": [3.0]}), "ids": string(["S1", "S2"])},
    "after": string(["read", "too"]), "x": np.array([[1.0, 2.0]]),
}
spectra = np.array([[11.0, 12, 13], [21, 22, 23], [31, 32, 33], [41, 42, 43]])
tablets = {"study": {  # as PATworks' tablets.mat, with 4 tablets for calibration, 3 for test and 2 on both instruments
    "X": spectra, "y": np.array([[101.0], [102], [103], [104]]),
    "XTest": 100 + spectra[:3], "yTest": np.array([[201.0], [202], [203]]), "XTest2": 200 + spectra[:3],
    "XAxis": np.array([[600.0, 602, 604]]), "XAxisUnits": string(["nm"]),
    "Responses": np.array([[301.0, 1, 101], [302, 2, 102], [303, 3, 103], [304, 4, 104]]), "TestResponses": np.array([[401.0, 11, 201], [402, 12, 202], [403, 13, 203]]),
    "ResponseNames": string(["weight", "hardness", "assay"]), "ResponseUnits": string(["mg", "kp", "mg"]),
    "ReferenceUncertainty": np.array([[0.5]]), "NominalAssay": np.array([[150]], dtype=np.uint8),
    "TransferStandards": {"Primary": spectra[[1, 3]], "Secondary": 0.5 + spectra[[1, 3]], "y": np.array([[102.0], [104]]), "CalibrationRowsInX": np.array([[2.0], [4]])},
    "SampleIDs": string(["Cal_1"], ["Cal_2"], ["Cal_3"], ["Cal_4"]), "TestSampleIDs": string(["Test_1"], ["Test_2"], ["Test_3"]),
}}
for name, made, is_packed, how in (
    ("strings_v7.mat", strings, True, "strings, by mat-io, packed"), ("strings_v6.mat", strings, False, "strings, by mat-io, not packed"),
    ("tables_v7.mat", objects, True, "strings beside tables and dates, by mat-io"),
    ("made_up_tablets_v7.mat", tablets, True, "a study in the layout of PATworks' tablets, by mat-io"),
):
    matio.save_to_mat(str(OUT / name), made, version="v7", do_compression=is_packed)
    data = (OUT / name).read_bytes()
    (OUT / name).write_bytes(HEAD.ljust(116) + data[116:])  # (without the date)
    record(name, how=how, strings=True)
    for key, v in made.items():
        if isinstance(v, np.ndarray) and v.dtype == TEXT and expected[name]["variables"][key] != texts(v):
            sys.exit(f"{name}, {key}: mat-io reads {expected[name]['variables'][key]!r}, not {v!r}")


def wrapper(*values):
    """A subsystem with these string arrays, each given as its numbers of 64 bits."""
    count = len(values)
    names = b"any\0string\0".ljust(16, b"\0")
    tables = [
        [0, 0, 0, 0, 0, 2, 0, 0],  # classes: none, then "string"
        [0, 0] + [n for k in range(count) for n in (1, 1, 1, k)],  # saved properties: none, then "any" with the value k
        [0] * 6 + [n for k in range(count) for n in (1, 0, 0, k + 1, 0, k + 1)],  # objects
        [0, 0], [], [], [0, 0],
    ]
    places = list(itertools.accumulate((4 * len(t) for t in tables), initial=40 + len(names)))
    table = struct.pack("<10I", 4, 2, *places) + names + b"".join(struct.pack(f"<{len(t)}I", *t) for t in tables)
    defaults = matrix("cell", [2, 1], "", *[matrix("struct", [1, 0], "", fields([]))] * 2)  # for each class: none
    cell = [matrix("uint8", [len(table), 1], "", element(UINT8, table)), EMPTY, *[matrix("uint64", [1, len(v)], "", stored(UINT64, v)) for v in values], defaults, matrix("int32", [2, 1], "", stored(INT32, [0, 0])), defaults]
    held = matrix("opaque", None, "", element(INT8, b"MCOS"), element(INT8, b"FileWrapper__"), matrix("cell", [len(cell), 1], "", *cell))
    content = b"\0\1IM\0\0\0\0" + matrix("struct", [1, 1], "", fields(["MCOS"], held, width=5))
    return matrix("uint8", [1, len(content)], "", element(UINT8, content))


front = opaque("noTexts", "string", 1, 1) + opaque("noRows", "string", 2, 1) + matrix("double", [1, 1], "x", stored(UINT8, [1])) + opaque("word", "string", 3, 1)
(OUT / "strings_none.mat").write_bytes(header(128 + len(front)) + front + wrapper([1, 2, 0, 0], [1, 2, 0, 3], [1, 2, 1, 1, 2, ord("n") | ord("m") << 16]))
record("strings_none.mat", how="byte by byte: string arrays of no texts", strings=True)

legacy = subprocess.run(["git", "-C", sys.argv[1], "show", f"{COMMIT}:tests/fixtures/granule_legacy_objects.mat"], check=True, capture_output=True).stdout
(OUT / "patworks_legacy_objects.mat").write_bytes(legacy)
record("patworks_legacy_objects.mat", how="PATworks' tests/fixtures/granule_legacy_objects.mat")

# ---------------------------------------------------------------- refused

refused = {}


def refuse(name, data, code):
    (OUT / name).write_bytes(data)
    refused[name] = code


scipy.io.savemat(OUT / "version4.mat", {"x": np.arange(6.0).reshape(2, 3), "word": "nm"}, format="4")
refused["version4.mat"] = "MAT_UNSUPPORTED"
sun = struct.pack(">5i", 1000, 2, 3, 0, 2) + b"x\0" + struct.pack(">6d", 0, 3, 1, 4, 2, 5)  # (as MATLAB 4 wrote it on a Sun: 1000 is that computer, and double)
refuse("version4_sun.mat", sun, "MAT_UNSUPPORTED")
if not np.array_equal(scipy.io.loadmat(OUT / "version4_sun.mat")["x"], np.arange(6.0).reshape(2, 3)):
    sys.exit("version4_sun.mat: SciPy reads other numbers")
refuse("bigendian.mat", header(order=">") + matrix("double", [1, 2], "x", stored(DOUBLE, [1.0, 2.0], ">"), order=">"), "MAT_UNSUPPORTED")
refuse("version73.mat", (b"MATLAB 7.3 MAT-file, made by tools/make_mat_fixtures.py".ljust(116) + b"\0" * 8 + b"\0\2IM").ljust(512, b"\0") + b"\x89HDF\r\n\x1a\n" + b"\0" * 88, "MAT_UNSUPPORTED")

(OUT / "expected.json").write_text(json.dumps({"generator": "tools/make_mat_fixtures.py", "scipy": scipy.__version__, "matio": MATIO, "numpy": np.__version__, "patworks": COMMIT, "files": expected, "refused": refused}, ensure_ascii=False, allow_nan=False).replace('"files": {', '"files": {\n').replace('}}, "', '}},\n"') + "\n")
print(f"{len(expected)} files with {sum(len(f['variables']) for f in expected.values())} variables, {len(refused)} refused, by SciPy {scipy.__version__} and mat-io {MATIO}")
