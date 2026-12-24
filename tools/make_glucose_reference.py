#!/usr/bin/env python3
"""Independent reference for the glucose study by its real batches.

    python3 tools/make_glucose_reference.py /path/to/patworks

PATworks 1.2.0 found that the 786 rows of glucose.mat are 728 different
spectra of 37 batches, and that the five sets are not five runs: sets 1 and 2
hold the same 22 batches. This script takes each spectrum once (found here by
comparing the spectra; tools/convert_glucose.py goes by the sample names) with
the mean of its references, and computes with NumPy alone, SNV and PLS1 by
deflation of tools/make_handoff_reference.py (the engine uses IKPLS):

  byBatch   every spectrum predicted by a model that has not seen its batch,
            37 folds, 4 and 12 components
  bySet     the same with the five sets left out in turn, 12 components
  set2      set 2 predicted with 12 components from all other sets (which hold
            the same batches), from these without the batch being predicted,
            and from the batches that are not in set 2 at all

The counts it asserts are those of PATworks' PublicStudiesTest. It writes
crates/patworks-core/tests/fixtures/glucose_reference.json: row numbers, folds
and predictions, no spectrum and no reference value.
"""
import json
import pathlib
import sys

import numpy as np

from convert_glucose import read_study
from make_handoff_reference import pls1, snv


def main():
    study, codes, digest = read_study(sys.argv[1])
    stored, reference, sets = np.asarray(study["X"], float), np.asarray(study["y"], float).ravel(), np.asarray(study["BatchID"], int).ravel()
    codes = np.array(codes)
    _, first, spectrum, copies = np.unique(stored, axis=0, return_index=True, return_inverse=True, return_counts=True)
    spectrum = spectrum.ravel()
    means = np.bincount(spectrum, reference) / copies
    order = np.argsort(first)
    row = first[order]
    X, y, group, batch = snv(stored[row]), means[order], sets[row], codes[row]
    twice = [np.flatnonzero(spectrum == k) for k in np.flatnonzero(copies == 2)]
    assert len(row) == 728 and copies.max() == 2 and len(twice) == 58
    assert sum(reference[a] != reference[b] for a, b in twice) == 54
    assert sum(sets[a] != sets[b] for a, b in twice) == 24 and all(codes[a] == codes[b] for a, b in twice)
    assert len(set(batch)) == 37 and set(codes[sets == 1]) == set(codes[sets == 2])
    assert [len(set(codes[sets == k])) for k in range(1, 6)] == [22, 22, 4, 9, 2]
    assert np.bincount(group)[1:].tolist() == [306, 141, 122, 128, 31]
    np.testing.assert_allclose([y.sum(), y.min(), y.max()], [13644.2, 0.1, 47.8], rtol=0, atol=1e-9)

    def left_out(labels, components, rows=np.arange(len(row))):
        """Predictions of `rows`, each from all rows with another label."""
        out = np.empty(len(rows))
        for label in np.unique(labels[rows]):
            out[labels[rows] == label] = pls1(X[labels != label], y[labels != label], X[rows][labels[rows] == label], components)
        return out

    def result(predictions, rows=np.arange(len(row)), **more):
        return {**more, "rmse": float(np.sqrt(np.mean((predictions - y[rows]) ** 2))), "predictions": predictions.tolist()}

    two = np.flatnonzero(group == 2)
    others, foreign = group != 2, ~np.isin(batch, batch[two])
    without = np.empty(len(two))
    for name in np.unique(batch[two]):
        train = others & (batch != name)
        without[batch[two] == name] = pls1(X[train], y[train], X[two][batch[two] == name], 12)
    names = list(dict.fromkeys(batch.tolist()))
    out = {
        "script": "tools/make_glucose_reference.py", "sha256": digest,
        "row": row.tolist(), "set": group.tolist(), "fold": [names.index(b) for b in batch],
        "byBatch": {str(k): result(left_out(batch, k)) for k in (4, 12)},
        "bySet": result(left_out(group, 12)),
        "set2": {
            "sameBatches": result(pls1(X[others], y[others], X[two], 12), two, trainingRows=int(others.sum())),
            "withoutTheBatch": result(without, two),
            "otherBatches": result(pls1(X[foreign], y[foreign], X[two], 12), two, trainingRows=int(foreign.sum()), trainingBatches=len(set(batch[foreign]))),
        },
    }
    target = pathlib.Path(__file__).resolve().parent.parent / "crates/patworks-core/tests/fixtures/glucose_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"wrote {target} ({target.stat().st_size} bytes)")
    print({k: v["rmse"] for k, v in [*out["byBatch"].items(), ("set", out["bySet"]), *out["set2"].items()]}, out["set2"]["otherBatches"]["trainingRows"], out["set2"]["otherBatches"]["trainingBatches"], np.bincount(group[foreign]))


if __name__ == "__main__":
    main()
