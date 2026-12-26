#!/usr/bin/env python3
"""Independent numbers for the figures of pw.plots, by NumPy.

    python3 -I tools/make_plots_reference.py

Writes crates/patworks-core/tests/fixtures/plots_reference.json, read by
tools/check_plots.mjs. Written from what PATworks' help texts say that a plot
shows, not from the port:

  spectra   web/data/beer.json. The mean and the standard deviation (n - 1) of
            the spectra of each group at each wavelength: by part of the study
            (40 calibration, 20 test), and by three classes of the reference
            value (below 10.6, below 11.5, the rest). Every 25th wavelength,
            and the sum over all of them, which holds the others too.
            With a gap in one spectrum of a group, the mean and the deviation
            of that group are missing there and nowhere else.
"""
import json
import pathlib

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parent.parent
EVERY = 25


def groups_of(X, labels, names):
    out = []
    for name in names:
        rows = X[np.array([label == name for label in labels])]
        mean, sd = np.mean(rows, axis=0), np.std(rows, axis=0, ddof=1)
        out.append({"group": name, "n": len(rows), "mean": mean[::EVERY].tolist(), "sd": sd[::EVERY].tolist(), "sumOfMeans": float(np.sum(mean)), "sumOfSDs": float(np.sum(sd))})
    return out


def main() -> None:
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    X = np.array(beer["calibration"]["X"] + beer["test"]["X"], dtype=float)
    y = np.array(beer["calibration"]["y"] + beer["test"]["y"], dtype=float)
    roles = ["calibration"] * len(beer["calibration"]["y"]) + ["test"] * len(beer["test"]["y"])
    classes = ["low" if v < 10.6 else "medium" if v < 11.5 else "high" for v in y]
    # A gap in the third spectrum, wavelengths 100 to 104 (from 0): the calibration has it, the test spectra do not.
    broken = X.copy()
    broken[2, 100:105] = np.nan
    gone = {name: np.flatnonzero(np.isnan(np.mean(broken[[label == name for label in roles]], axis=0))).tolist() for name in ("calibration", "test")}
    out = {
        "note": "NumPy's numbers for the figures of pw.plots, written by tools/make_plots_reference.py.",
        "spectra": {"study": "web/data/beer.json", "every": EVERY, "byRole": groups_of(X, roles, ["calibration", "test"]), "byClass": groups_of(X, classes, ["low", "medium", "high"]), "gap": {"row": 2, "from": 100, "to": 105, "missing": gone}},
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/plots_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}")


if __name__ == "__main__":
    main()
