#!/usr/bin/env python3
"""Convert the PATworks glucose study for tools/check_glucose.mjs.

    python3 tools/convert_glucose.py /path/to/patworks

Reads +patworks/+datasets/data/studies/glucose.mat (786 rows x 2729 variables
in five sets; the PATworks author's own data, redistributed with PATworks),
checks its SHA-256, and writes to local-data/ (not committed):
  glucose.X.f64   the 786 rows as stored, little-endian float64, row-major
  glucose.json    axis, glucose (g/L) and set (`batch`, as the file names it)
                  of every row, digest; and `spectra`, the study as PATworks'
                  datasets.load("glucose") gives it since 1.2.0: each of the
                  728 different spectra once, with the 0-based row of its
                  first copy, the mean of its references, its set and its
                  real batch

The five sets are not five runs. The real batch is the start of the sample's
name ("bio" and four digits); there are 37, and sets 1 and 2 hold the same 22.
"""
import hashlib
import json
import pathlib
import re
import sys

import numpy as np
import scipy.io

EXPECTED_SHA256 = "daf1ba540bdbf3b183972d997ae180f4238c08e010322f00e43b4f1f0fef3d24"


def sample_names(contents: dict, count: int) -> list[str]:
    """study.SampleIDs, a MATLAB string array. SciPy leaves those undecoded in
    the file's object workspace: the words 1, 2 (dimensions), rows, columns,
    then a length per string, then all text as UTF-16."""
    data = contents["__function_workspace__"].ravel().astype(np.uint8).tobytes()
    for at in range(0, len(data) - 32, 8):
        one, dimensions, rows, columns = (int(v) for v in np.frombuffer(data, "<u8", 4, at))
        if one == 1 and dimensions == 2 and rows * columns == count:
            ends = np.cumsum(np.frombuffer(data, "<u8", count, at + 32)).tolist()
            start = at + 32 + 8 * count
            text = data[start : start + 2 * ends[-1]].decode("utf-16-le")
            return [text[a:b] for a, b in zip([0, *ends], ends)]
    raise SystemExit("glucose.mat: study.SampleIDs not found")


def read_study(root: str) -> tuple[dict, list[str], str]:
    """The study, the batch of every row and the file's digest."""
    source = pathlib.Path(root) / "+patworks/+datasets/data/studies/glucose.mat"
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if digest != EXPECTED_SHA256:
        raise SystemExit(f"glucose.mat checksum {digest} differs from the expected revision")
    study = scipy.io.loadmat(source, simplify_cells=True)["study"]
    names = sample_names(scipy.io.loadmat(source), len(study["X"]))
    codes = [re.match(r"bio\d{4}", name.lower()) for name in names]
    if not all(codes):
        raise SystemExit("glucose.mat: a sample name does not begin with its batch")
    study["names"] = names
    return study, [code[0] for code in codes], digest


def main() -> None:
    study, codes, digest = read_study(sys.argv[1])
    X = np.ascontiguousarray(study["X"], dtype="<f8")
    y = np.asarray(study["y"], dtype=float).ravel()
    batch = np.asarray(study["BatchID"]).ravel()
    if X.shape != (786, 2729) or y.shape != (786,) or batch.shape != (786,):
        raise SystemExit(f"unexpected shapes {X.shape}, {y.shape}, {batch.shape}")
    copies: dict[str, list[int]] = {}
    for i, name in enumerate(study["names"]):
        copies.setdefault(name, []).append(i)
    if any((X[rows] != X[rows[0]]).any() for rows in copies.values()):
        raise SystemExit("two samples of one name have different spectra")
    first = [rows[0] for rows in copies.values()]
    out = pathlib.Path(__file__).resolve().parent.parent / "local-data"
    out.mkdir(exist_ok=True)
    (out / "glucose.X.f64").write_bytes(X.tobytes(order="C"))
    meta = {
        "name": "glucose",
        "source": "PATworks +patworks/+datasets/data/studies/glucose.mat",
        "sourceSha256": digest,
        "rows": X.shape[0],
        "cols": X.shape[1],
        "axis": np.asarray(study["XAxis"], dtype=float).ravel().tolist(),
        "y": y.tolist(),
        "batch": [int(b) for b in batch],
        "spectra": {
            "row": first,
            "y": [float(y[rows].mean()) for rows in copies.values()],
            "set": [int(batch[i]) for i in first],
            "batch": [codes[i] for i in first],
        },
    }
    (out / "glucose.json").write_text(json.dumps(meta))
    print(f"wrote {out}/glucose.X.f64 ({X.nbytes} bytes) and glucose.json; "
          f"{len(first)} different spectra of {len(set(codes))} batches in {len(set(meta['batch']))} sets")


if __name__ == "__main__":
    main()
