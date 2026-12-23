#!/usr/bin/env python3
"""Independent NumPy reference for two recipes that the page's controls cannot show.

    python3 -I tools/make_recipe_reference.py

Writes tools/fixtures/recipe_reference.json, read by tools/check_recipe_page.mjs
(section "steps the controls cannot show").

Data: web/data/beer.json, all variables, venetian blinds of 5 folds.

- derivative, then SNV, PLS with 4 latent variables: the Savitzky-Golay first
  derivative (15 points, order 2) as the slope of a least-squares parabola
  through each window (numpy.linalg.pinv), the ends repeated; PLS1 by NIPALS
  with deflation.
- SNV twice, PCR with 3 principal components: the scores from numpy.linalg.svd
  of the centred spectra, the response regressed on them by numpy.linalg.lstsq.

Every step is fitted inside each fold. Prints the four errors.
"""
import json
import pathlib

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[1]


def snv(x):
    return (x - x.mean(axis=1, keepdims=True)) / x.std(axis=1, keepdims=True)


def slope(x, window=15):
    half = window // 2
    fit = np.linalg.pinv(np.vander(np.arange(-half, half + 1), 3, increasing=True))[1]
    padded = np.pad(x, ((0, 0), (half, half)), mode="edge")
    return np.lib.stride_tricks.sliding_window_view(padded, window, axis=1) @ fit


def pls(x, y, count):
    """NIPALS PLS1: predictions of new rows for 1 to count latent variables."""
    mx, my = x.mean(axis=0), y.mean()
    e, f = x - mx, y - my
    ws, ps, qs = [], [], []
    for _ in range(count):
        w = e.T @ f
        w /= np.linalg.norm(w)
        t = e @ w
        p = e.T @ t / (t @ t)
        q = f @ t / (t @ t)
        e, f = e - np.outer(t, p), f - q * t
        ws.append(w), ps.append(p), qs.append(q)

    def predict(new):
        w, p, q = (np.array(v).T for v in (ws, ps, qs))
        return [my + (new - mx) @ (w[:, :k] @ np.linalg.solve(p[:, :k].T @ w[:, :k], q[:k])) for k in range(1, count + 1)]

    return predict


def pcr(x, y, count):
    mx = x.mean(axis=0)
    loadings = np.linalg.svd(x - mx, full_matrices=False)[2]

    def predict(new):
        out = []
        for k in range(1, count + 1):
            design = lambda rows: np.column_stack([np.ones(len(rows)), (rows - mx) @ loadings[:k].T])
            out.append(design(new) @ np.linalg.lstsq(design(x), y, rcond=None)[0])
        return out

    return predict


def main():
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    (x, y), (xt, yt) = ((np.array(beer[role]["X"], float), np.array(beer[role]["y"], float)) for role in ("calibration", "test"))
    rmse = lambda a, b: float(np.sqrt(np.mean((a - b) ** 2)))
    out = {}
    for name, prepare, model, count in (("derivative-snv-pls", lambda v: snv(slope(v)), pls, 4), ("snv-snv-pcr", lambda v: snv(snv(v)), pcr, 3)):
        z, zt = prepare(x), prepare(xt)
        held = np.zeros((count, len(y)))
        for fold in range(5):
            rows = np.arange(len(y)) % 5 == fold
            held[:, rows] = model(z[~rows], y[~rows], count)(z[rows])
        test = model(z, y, count)(zt)
        out[name] = {"rmsecv": [rmse(v, y) for v in held], "rmsep": rmse(test[-1], yt), "outOfFold": held[-1].tolist(), "test": test[-1].tolist()}
        print(name, out[name]["rmsecv"][-1], out[name]["rmsep"])
    (ROOT / "tools/fixtures/recipe_reference.json").write_text(json.dumps(out) + "\n")


main()
