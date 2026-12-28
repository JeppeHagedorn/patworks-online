#!/usr/bin/env python3
"""Independent NumPy references for what preprocessing steps tell beside their
numbers, on beer spectra: the lambda that a WhittakerFilter chooses with its
criteria, and what the column scalers and scatter corrections learned.

    python3 -I tools/make_prep_details_reference.py

Written from the definitions in PATworks' class help and in Eilers (2003), not
from the Rust code. The smoother is the dense inverse of I + lambda D'D (the
engine solves a banded system and has the diagonal of the hat matrix from a
recursion): generalized cross-validation mean(r^2) / (1 - tr(H) / p)^2, and the
leave-one-out error sqrt(mean((r / (1 - h))^2)). The statistics are NumPy's.

All on variables 300-359. Fitted on the 40 calibration rows; the criteria are
of the first five test rows, both with noise added (noisy()), as the measured
spectra are too smooth to need a lambda. Writes
crates/patworks-core/tests/fixtures/prep_details_reference.json, read by
tools/check_prep_details.mjs.
"""
import json
import pathlib

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
CAL = np.array(beer["calibration"]["X"], dtype=float)[:, 300:360]
TEST = np.array(beer["test"]["X"], dtype=float)[:5, 300:360]
n, p = CAL.shape


def noisy(X):
    """The spectra with noise that differs from row to row: 0.0004 (row + 1) sin(k^2 mod 1009), k the place of the value."""
    k = np.arange(X.size, dtype=float).reshape(X.shape)
    return X + 0.0004 * (np.arange(len(X))[:, None] + 1) * np.sin(k * k % 1009)


GRID = [0.1, 1.0, 10.0, 100.0, 1000.0, 10000.0]


def r(a):
    return [r(row) for row in a] if np.ndim(a) > 1 else [float(f"{v:.14g}") for v in a]


D = np.diff(np.eye(p), 2, axis=0)
HATS = [np.linalg.inv(np.eye(p) + lam * D.T @ D) for lam in GRID]


def criteria(X, rule):
    columns = []
    for H in HATS:
        residual = X - X @ H.T
        h = np.diag(H)
        columns.append((residual**2).mean(1) / (1 - h.sum() / p) ** 2 if rule == "gcv" else np.sqrt(((residual / (1 - h)) ** 2).mean(1)))
    return np.array(columns).T


whittaker = []
for rule in ["gcv", "cv"]:
    own, calibration = criteria(noisy(TEST), rule), criteria(noisy(CAL), rule)
    whittaker.append({
        "lambda": rule,
        "criteria": r(own),
        "lambdas": [GRID[k] for k in own.argmin(1)],
        "calibrationLambda": GRID[calibration.sum(0).argmin()],
    })

mean, sd = CAL.mean(0), np.sqrt(((CAL - CAL.mean(0)) ** 2).mean(0))
l1 = CAL / np.abs(CAL).sum(1, keepdims=True)
reference = np.median(l1, axis=0)
spread = CAL.max(0) - CAL.min(0)
learned = [
    {"step": {"op": "StandardScaler"}, "mean": r(mean), "scale": r(sd)},
    {"step": {"op": "ParetoScaler", "P": 0.3}, "mean": r(mean), "scale": r(sd**0.3)},
    {"step": {"op": "MeanCenter"}, "mean": r(mean)},
    {"step": {"op": "MSC"}, "referenceSpectrum": r(mean), "fittedWeights": [1.0] * p},
    {"step": {"op": "EMSC", "Method": "median"}, "referenceSpectrum": r(np.median(CAL, axis=0)), "fittedWeights": [1.0] * p},
    {"step": {"op": "PQN"}, "reference": r(reference), "usableVariables": np.flatnonzero(np.abs(reference) > np.sqrt(np.finfo(float).eps) * np.abs(reference).max()).tolist()},
    {"step": {"op": "MinMaxScaler", "FeatureRange": [-1, 2]}, "dataMin": r(CAL.min(0)), "dataMax": r(CAL.max(0)), "scale": r(3 / spread), "offset": r(-1 - CAL.min(0) * 3 / spread)},
    {"step": {"op": "VastScaler", "Center": "median", "Scaling": "range"}, "centerValues": r(np.median(CAL, axis=0)), "scale": r(spread)},
    {"step": {"op": "BlockScaler"}, "centerValues": r(mean), "scale": r(np.full(p, np.linalg.norm(CAL.std(0, ddof=1))))},
]
target = ROOT / "crates/patworks-core/tests/fixtures/prep_details_reference.json"
target.write_text(json.dumps({"generator": "tools/make_prep_details_reference.py", "numpy": np.__version__, "columns": [300, 360], "lambdaGrid": GRID, "whittaker": whittaker, "learned": learned}, separators=(",", ":"), allow_nan=False) + "\n")
print(f"wrote {target.name}: {len(whittaker)} criteria, {len(learned)} steps ({target.stat().st_size // 1024} kB)")
