#!/usr/bin/env python3
"""An independent reference (NumPy) for averaging, joining and ordering rows.

    python3 -I tools/make_samples_reference.py

Writes crates/patworks-core/tests/fixtures/samples_reference.json, read by
tools/check_samples.mjs. The rows are drawn with a fixed seed: 60 scans of 17
samples in a shuffled order, one to seven scans each, on 9 channels, with
gaps in the spectra, reference values that are missing and one sample without
any. The means and medians are NumPy's (mean, median, nanmean, nanmedian);
the join and the orders are plain Python. Missing entries are null.
"""
import json
import pathlib

import numpy as np

OUT = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/samples_reference.json"
CHANNELS = 9


def plain(values):
    """Nested lists with None for NaN."""
    if isinstance(values, (list, np.ndarray)):
        return [plain(v) for v in values]
    value = float(values)
    return None if np.isnan(value) else value


def rows_of(labels):
    """label -> its rows, in the order of the first rows."""
    members = {}
    for row, label in enumerate(labels):
        members.setdefault(label, []).append(row)
    return members


def averaged(X, y, labels, statistic):
    spectrum, reference = (np.mean, np.nanmean) if statistic == "mean" else (np.median, np.nanmedian)
    members = rows_of(labels)
    return {
        "labels": list(members),
        "counts": [len(rows) for rows in members.values()],
        "X": plain([spectrum(X[rows], axis=0) for rows in members.values()]),
        "y": plain([reference(y[rows]) if np.any(~np.isnan(y[rows])) else np.nan for rows in members.values()]),
    }


def main():
    rng = np.random.default_rng(20261224)
    sizes = [1, 2, 3, 4, 5, 6, 7, 1, 2, 3, 4, 5, 6, 3, 3, 4, 1]
    samples = np.repeat(np.arange(1, len(sizes) + 1), sizes)
    rng.shuffle(samples)
    n = samples.size
    X = rng.normal(2.0, 1.0, (n, CHANNELS)) * 10.0 ** rng.integers(-3, 4, (n, 1))
    X[rng.random((n, CHANNELS)) < 0.02] = np.nan
    y = rng.normal(12.0, 3.0, n)
    y[rng.random(n) < 0.2] = np.nan
    y[samples == 6] = np.nan  # a sample without any reference value
    names = [f"R{k}" for k in samples]
    minutes = rng.permutation(n) * 7 + 3
    times = [str(np.datetime64("2026-01-31T22:00") + np.timedelta64(int(m), "m")).replace("T", " ") for m in minutes]
    # A table of temperatures by sample number, in another order, without samples 3 and 9 and with two nobody measured.
    keys = [int(k) for k in rng.permutation([k for k in range(1, 20) if k not in (3, 9)])]
    temperature = {k: round(20 + 0.5 * k, 1) for k in keys}
    out = {
        "description": "Rows drawn with a fixed seed, and what NumPy and Python give for averaging, joining and ordering them (see the generator's docstring).",
        "generator": "tools/make_samples_reference.py",
        "tolerance": 1e-12,
        "X": plain(X),
        "y": plain(y),
        "sample": names,
        "number": [int(k) for k in samples],
        "time": times,
        "average": {
            "mean": averaged(X, y, names, "mean"),
            "median": averaged(X, y, names, "median"),
        },
        "join": {"keys": keys, "temperature": [temperature[k] for k in keys], "expected": [temperature.get(int(k)) for k in samples]},
        "order": {
            "number": sorted(range(n), key=lambda row: (samples[row], row)),
            "sample": sorted(range(n), key=lambda row: (int(names[row][1:]), row)),  # R2 before R10
            "time": sorted(range(n), key=lambda row: times[row]),
        },
    }
    OUT.write_text(json.dumps(out, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"wrote {OUT.name}: {n} rows, {len(sizes)} samples")


if __name__ == "__main__":
    main()
