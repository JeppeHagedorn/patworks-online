#!/usr/bin/env python3
"""Convert the PATworks glucose study for tools/check_glucose.mjs.

    python3 tools/convert_glucose.py /path/to/patworks

Reads +patworks/+datasets/data/studies/glucose.mat (786 bioreactor spectra x
2729 variables, five runs; the PATworks author's own data, redistributed with
PATworks), checks its SHA-256, and writes to local-data/ (not committed):
  glucose.X.f64   the spectra, little-endian float64, row-major
  glucose.json    axis, glucose (g/L), run of every row, digest
"""
import hashlib
import json
import pathlib
import sys

import numpy as np
import scipy.io

EXPECTED_SHA256 = "daf1ba540bdbf3b183972d997ae180f4238c08e010322f00e43b4f1f0fef3d24"


def main() -> None:
    source = pathlib.Path(sys.argv[1]) / "+patworks/+datasets/data/studies/glucose.mat"
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if digest != EXPECTED_SHA256:
        raise SystemExit(f"glucose.mat checksum {digest} differs from the expected revision")
    study = scipy.io.loadmat(source, simplify_cells=True)["study"]
    X = np.ascontiguousarray(study["X"], dtype="<f8")
    y = np.asarray(study["y"], dtype=float).ravel()
    batch = np.asarray(study["BatchID"]).ravel()
    if X.shape != (786, 2729) or y.shape != (786,) or batch.shape != (786,):
        raise SystemExit(f"unexpected shapes {X.shape}, {y.shape}, {batch.shape}")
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
    }
    (out / "glucose.json").write_text(json.dumps(meta))
    print(f"wrote {out}/glucose.X.f64 ({X.nbytes} bytes) and glucose.json; runs {sorted(set(meta['batch']))}")


if __name__ == "__main__":
    main()
