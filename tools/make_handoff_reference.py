#!/usr/bin/env python3
"""Independent reference for the handoff's Appendix A2 (beer) and A3 (glucose).

    python3 tools/make_handoff_reference.py /path/to/patworks

Runs the handoff's own NumPy oracle (SNV with the population SD; PLS1 by
successive single-response deflation, centred, unscaled), keeps its asserts
against the published summary values, and writes every row-level prediction
at full precision to crates/patworks-core/tests/fixtures/handoff_reference.json.
This is not the production algorithm (IKPLS) and not MATLAB output: it is a
separate implementation, so agreement tests the port rather than restating it.
"""
import json
import pathlib
import platform
import sys
from hashlib import sha256

import numpy as np
import scipy
from scipy.io import loadmat

DIGESTS = {
    "beer": "a07c00fb7a3938e0a7e2359cbc9e8bfefb1902b5dbc8a0430ff2fe2f7a35120f",
    "glucose": "daf1ba540bdbf3b183972d997ae180f4238c08e010322f00e43b4f1f0fef3d24",
}


def study(base, name):
    path = base / f"{name}.mat"
    assert sha256(path.read_bytes()).hexdigest() == DIGESTS[name], "Check fixture revision"
    return loadmat(path, simplify_cells=True)["study"]


def snv(X):
    sd = X.std(axis=1, keepdims=True, ddof=0)
    assert np.all(sd > 0)
    return (X - X.mean(axis=1, keepdims=True)) / sd


def pls1(X, y, test, components):
    # Independent PLS1 via successive deflation, centred without autoscaling.
    mean = X.mean(axis=0)
    A, u, b = X - mean, test - mean, y - y.mean()
    pred = np.full(len(test), y.mean(), dtype=float)
    for _ in range(components):
        w = A.T @ b
        norm = np.linalg.norm(w)
        assert norm > 0
        w /= norm
        t = A @ w
        assert t @ t > 0
        p = (t @ A) / (t @ t)
        q = (t @ b) / (t @ t)
        new = u @ w
        pred += new * q
        u -= np.outer(new, p)
        A -= np.outer(t, p)
        b -= t * q
    return pred


def floats(a):
    return [float(v) for v in np.asarray(a).ravel()]


def main() -> None:
    base = pathlib.Path(sys.argv[1]) / "+patworks/+datasets/data/studies"
    out = {
        "algorithm": "PLS1 by successive deflation, centred, no scaling; SNV with population SD (handoff Appendix A4)",
        "versions": {"python": platform.python_version(), "numpy": np.__version__, "scipy": scipy.__version__},
    }

    beer = study(base, "beer")
    X, Xt = (snv(beer[k].astype(float)) for k in ("X", "XTest"))
    y, yt = (beer[k].astype(float).ravel() for k in ("y", "yTest"))
    assert X.shape == (40, 926) and Xt.shape == (20, 926)
    pred = pls1(X, y, Xt, 4)
    err = pred - yt
    folds = np.arange(40) % 5
    cv = np.full(40, np.nan)
    for j in range(5):
        hold = folds == j
        cv[hold] = pls1(X[~hold], y[~hold], X[hold], 4)
    stats = [np.sqrt(np.mean((cv - y) ** 2)), np.sqrt(np.mean(err**2)), err.mean(),
             1 - (err @ err) / np.sum((yt - yt.mean()) ** 2), np.sum(err[:2] ** 2) / (err @ err)]
    np.testing.assert_allclose(stats, [1.1864142820, 0.7921665930, 0.0042708778, 0.8946486220, 0.7031955304], rtol=0, atol=1e-8)
    out["beer"] = {
        "sha256": DIGESTS["beer"],
        "recipe": "SNV, 400-2250 nm (926 variables), PLS1 4 LV centred unscaled, fit on 40 calibration rows",
        "statNames": ["RMSECV (venetian, 5 folds)", "RMSEP", "bias", "R2 test", "share of test SSE in rows 1-2"],
        "stats": floats(stats),
        "testPredictions": floats(pred),
        "foldIds": [int(f) for f in folds],
        "outOfFoldPredictions": floats(cv),
    }

    g = study(base, "glucose")
    X, y, batch = g["X"].astype(float), g["y"].astype(float).ravel(), g["BatchID"].ravel()
    runs, counts = np.unique(batch, return_counts=True)
    assert X.shape == (786, 2729) and counts.tolist() == [333, 171, 122, 129, 31]
    out["glucose"] = {
        "sha256": DIGESTS["glucose"],
        "recipe": "each run held out once, PLS1 12 LV centred unscaled, 2729 variables",
        "batch": [int(b) for b in batch],
        "statNames": ["pooled RMSE", "equal-batch RMSE", "mean batch RMSE"],
    }
    for label, Z, expected in [("raw", X, [2.965514, 3.509707, 3.380214]), ("snv", snv(X), [2.995413, 3.294590, 3.173070])]:
        pred = np.full(len(y), np.nan)
        for run in runs:
            hold = batch == run
            pred[hold] = pls1(Z[~hold], y[~hold], Z[hold], 12)
        e2 = (pred - y) ** 2
        ms = np.array([e2[batch == run].mean() for run in runs])
        stats = [np.sqrt(e2.mean()), np.sqrt(ms.mean()), np.sqrt(ms).mean()]
        np.testing.assert_allclose(stats, expected, rtol=0, atol=1e-6)
        out["glucose"][label] = {"predictions": floats(pred), "perRunRmse": floats(np.sqrt(ms)), "stats": floats(stats)}

    target = pathlib.Path(__file__).resolve().parent.parent / "crates/patworks-core/tests/fixtures/handoff_reference.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"all asserts passed; wrote {target} ({target.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
